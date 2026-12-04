/**
 * The status bar's git chip: a disclosure button with a popover showing the vault's git status.
 * Renders nothing without a vault status to report on.
 */
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";
import "./StatusBar.css";

export interface GitStatus {
  branch: string;
  dirty: boolean | null;
  sha: string;
  refState?: "branch" | "detached" | "unknown";
  checking?: boolean;
}

export interface GitChipProps {
  /** The vault's own git status. */
  vault?: GitStatus;
  /** The vault's last commit, shown as a popover row and folded into the trigger's title. */
  lastCommit?: { sha: string; time: string };
  vaultName?: string;
}

function vaultBranchWord(vault: GitStatus): string {
  return vault.branch || (vault.refState === "detached" ? "detached HEAD" : "Git");
}

function vaultStateWord(vault: GitStatus): string {
  if (vault.dirty === null) return vault.checking ? "checking" : "status unknown";
  return vault.dirty ? "dirty" : "clean";
}

function vaultLabel(vault: GitStatus): string {
  return `${vaultBranchWord(vault)} · ${vaultStateWord(vault)}${vault.sha ? ` · ${vault.sha}` : ""}`;
}

function row(term: string, value: string) {
  return value ? (
    <>
      <dt>{term}</dt>
      <dd>{value}</dd>
    </>
  ) : null;
}

export function GitChip({ vault, lastCommit, vaultName }: GitChipProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const descId = useId();

  // Escape and outside mousedown. Focus leaving the wrap (Tab or otherwise) is the onBlur
  // handler below, not a window listener: closing it here as well would race, and the window
  // keydown can't tell a Tab that stays inside the popover from one that leaves it.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        setOpen(false);
        toggleRef.current?.focus();
        return;
      }
    }
    function onOutside(event: MouseEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onOutside);
    popoverRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onOutside);
    };
  }, [open]);

  function onWrapBlur(event: FocusEvent<HTMLSpanElement>): void {
    if (wrapRef.current && !wrapRef.current.contains(event.relatedTarget as Node)) setOpen(false);
  }

  if (!vault) return null;
  const name = vaultName ?? "vault";
  const descriptionText = lastCommit ? `last commit ${lastCommit.sha} ${lastCommit.time}` : null;

  return (
    // The wrap is a focus-containment boundary for the popover disclosure below, not a control:
    // onBlur only detects focus leaving it, the same role onOutside's mousedown listener plays.
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <span className="statusbar-git" ref={wrapRef} onBlur={onWrapBlur}>
      <button
        type="button"
        ref={toggleRef}
        className="git-chip mono"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={descriptionText ? `Git: ${name} · ${descriptionText}` : `Git: ${name}`}
        aria-describedby={descriptionText !== null ? descId : undefined}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="git-dot" aria-hidden="true" />
        <span>{vaultLabel(vault)}</span>
      </button>
      {descriptionText !== null ? (
        <span id={descId} hidden>
          {descriptionText}
        </span>
      ) : null}
      {open ? (
        <div
          role="dialog"
          aria-label="Git"
          className="git-popover menu-panel"
          tabIndex={-1}
          ref={popoverRef}
        >
          <dl>
            {row("Repository", `${name} (vault)`)}
            {row("Branch", vaultBranchWord(vault))}
            {row("State", vaultStateWord(vault))}
            {row("HEAD", vault.sha)}
            {row("Last commit", lastCommit?.time ?? "")}
          </dl>
        </div>
      ) : null}
    </span>
  );
}
