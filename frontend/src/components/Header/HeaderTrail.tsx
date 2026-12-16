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
  vault?: { enabled: boolean; disabled: boolean; onStop: () => void };
  host: {
    root: string | null;
    disabledReason: string | undefined;
    onChange: (allow: boolean) => void;
  };
}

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
  confirmCurrentMode = false,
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
  confirmCurrentMode?: boolean;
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
  const items = MODE_ITEMS;
  const label = items.find((item) => item.value === current)?.label ?? mode;
  const modeTitle =
    codexAccess === "vault-edits-unavailable"
      ? t("codex.access.vault_edits_unavailable")
      : codexAccess === "read-only"
        ? t("codex.access.read_only_detail")
        : codexAccess
          ? t(modeLocked ? "codex.access.vault_mode_locked" : "codex.access.vault_edits_detail")
          : modeLocked
            ? "Set by the bound profile"
            : "Permission mode for this chat";
  const findLabel = tools?.historyOnly
    ? "Send history"
    : `Find, select and export (${isMac() ? "⌘F" : "Ctrl+F"})`;
  const host = codexAccessControl?.host;
  const vault = codexAccessControl?.vault;
  const restricted = vault && !vault.enabled;
  const accessLabel = t("codex.access.allow_host");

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
      {mode && onMode ? (
        <Dropdown.Root open={open} onOpenChange={setOpen}>
          <Dropdown.Trigger
            className="mode-chip"
            disabled={modeLocked && !codexAccessControl}
            title={host?.root ?? modeTitle}
            aria-description={
              restricted
                ? t("codex.access.vault_choose_mode")
                : host
                  ? t("codex.access.host_hint")
                  : undefined
            }
            aria-label={`Mode: ${label}. Change mode${host?.root ? ` · ${t("codex.access.host_enabled")}` : ""}`}
            onClick={() => {
              if (!open) setOpen(true);
            }}
          >
            {label}
            {restricted && current !== "plan" ? ` · ${t("codex.access.vault_restricted")}` : null}
            {host?.root ? ` · ${t("codex.access.host_enabled")}` : null}
            <span aria-hidden="true">▾</span>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content
              className="chip-menu menu-panel permission-menu"
              side="bottom"
              align="end"
              sideOffset={6}
            >
              <Dropdown.Label className="lbl">Mode</Dropdown.Label>
              {vault && (
                <Dropdown.Label className="d chip-model-desc">
                  {t(restricted ? "codex.access.vault_choose_mode" : "codex.access.vault_active")}
                </Dropdown.Label>
              )}
              {items.map((item) => (
                <Dropdown.Item
                  key={item.value}
                  disabled={modeLocked}
                  className={`mi${item.value === current ? " on" : ""}`}
                  onSelect={() => {
                    if (
                      confirmCurrentMode ||
                      item.value !== current ||
                      (restricted && item.value !== "plan")
                    )
                      onMode(item.value);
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
              {vault?.enabled && (
                <>
                  <Dropdown.Separator className="sep" />
                  <Dropdown.Item className="mi" disabled={vault.disabled} onSelect={vault.onStop}>
                    <span className="chip-model-text">
                      <span className="chip-model-label">{t("codex.access.vault_stop")}</span>
                      <span className="d chip-model-desc">
                        {t("codex.access.vault_stop_detail")}
                      </span>
                    </span>
                  </Dropdown.Item>
                </>
              )}
              {host ? (
                <>
                  <Dropdown.Separator className="sep" />
                  <Dropdown.CheckboxItem
                    className="mi"
                    checked={Boolean(host.root)}
                    disabled={Boolean(host.disabledReason)}
                    onCheckedChange={host.onChange}
                    aria-label={accessLabel}
                    aria-describedby={accessDetails}
                  >
                    <span className="chip-check">
                      <Dropdown.ItemIndicator>✓</Dropdown.ItemIndicator>
                    </span>
                    <span className="chip-model-text" id={accessDetails}>
                      <span className="chip-model-label">{accessLabel}</span>
                      <span className="d chip-model-desc">{t("codex.access.host_detail")}</span>
                      <span className="d chip-model-desc">
                        {host.disabledReason ??
                          t(host.root ? "codex.access.host_active" : "codex.access.host_next")}
                      </span>
                      {host.root ? (
                        <span className="d mono chip-model-desc">{host.root}</span>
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
