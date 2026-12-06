import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef } from "react";
import type { CodeApi } from "../../clients/code/codeApi";
import "../Search/SearchPalette.css";
import "./FilePalette.css";
import { QuickOpen } from "./QuickOpen";

/** Ctrl+P (Cmd+P on macOS). The caller decides when the chord is taken at all. */
export function isFileFinderKey(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  mac: boolean,
): boolean {
  if (event.key.toLowerCase() !== "p" || event.altKey || event.shiftKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

const FOCUSABLE =
  "input:not(:disabled), button:not(:disabled), [href], [tabindex]:not([tabindex='-1'])";

export function FilePalette({
  api,
  workspaceId,
  folderName,
  trusted,
  onPick,
  onClose,
  restoreFocusOnPick = true,
}: {
  api: CodeApi;
  workspaceId: string;
  folderName: string;
  trusted: boolean;
  onPick: (ref: string) => void;
  onClose: () => void;
  /** False when `onPick` moves the focus itself; Escape and the backdrop still restore it. */
  restoreFocusOnPick?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // With `restoreFocusOnPick` off, a pick hands the focus to what it opened (the new file tab), so
  // the close that follows it must not take the focus back to where it was.
  const picked = useRef(false);

  // Focus moves in on open and back on close, except after a pick; an untrusted folder has a
  // disabled field, so the panel itself takes the focus and Escape and Tab still have somewhere
  // to start.
  useEffect(() => {
    const before = document.activeElement;
    const field = panel.current?.querySelector<HTMLElement>(FOCUSABLE);
    (field ?? panel.current)?.focus();
    return () => {
      if (!picked.current && before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  // Escape sits on the window, not the panel: a mousedown on the panel's padding blurs to
  // document.body, where a panel-scoped listener would never see the key.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      event.preventDefault();
      panel.current?.focus();
    } else if (event.shiftKey && (event.target === first || event.target === panel.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a dim click-away target; the keyboard path is Escape on the window
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className="palette file-tab-palette"
        role="dialog"
        aria-modal="true"
        aria-label={`Find a file in ${folderName}`}
        tabIndex={-1}
        onKeyDown={trapTab}
      >
        <h2 className="file-tab-palette-title">{`Find a file in ${folderName}`}</h2>
        <QuickOpen
          api={api}
          workspaceId={workspaceId}
          enabled={trusted}
          onSelectFile={(ref) => {
            picked.current = !restoreFocusOnPick;
            onPick(ref);
            onClose();
          }}
        />
      </div>
    </div>
  );
}
