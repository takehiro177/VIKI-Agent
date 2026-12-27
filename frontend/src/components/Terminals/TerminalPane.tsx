import { type ReactElement, useEffect, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { StartTerminalResult } from "../../state/terminals";
import { refusalWords } from "../../state/terminalTabs";
import "./Terminals.css";
import type { TerminalScreens } from "./TerminalScreens";

export interface TerminalPaneProps {
  /** The pane tab (`t1..t16`). It only names the body in the DOM: a screen belongs to its
   * terminal (`row.terminal_id`), never to the tab that shows it. */
  tabId: string;
  /** The terminal's list row; undefined while the list has none for this tab. */
  row: TerminalRow | undefined;
  screens: TerminalScreens;
  /** True only when the user just chose this tab; the screen takes the keyboard then. */
  autoFocus: boolean;
  /** Start again for this tab's ended terminal. The caller starts the new one, points the tab at
   * it and closes the ended one; it answers the start's result, or null when there was nothing
   * to start. */
  onStartAgain: () => Promise<StartTerminalResult | null>;
  onClose: () => void;
}

export function TerminalPane({
  tabId,
  row,
  screens,
  autoFocus,
  onStartAgain,
  onClose,
}: TerminalPaneProps): ReactElement | null {
  if (!row) return <div className="terminal-pane-empty" data-terminal-tab={tabId} />;
  if (row.ended) {
    return (
      <EndedBanner
        key={row.terminal_id}
        tabId={tabId}
        row={row}
        onStartAgain={onStartAgain}
        onClose={onClose}
      />
    );
  }
  return (
    <ScreenHost
      key={row.terminal_id}
      tabId={tabId}
      id={row.terminal_id}
      cols={row.cols}
      rows={row.rows}
      screens={screens}
      autoFocus={autoFocus}
    />
  );
}

/** Mounts the screen into a host div owned here, fits it once plus on every host resize; leaving
 * (the tab moved to another pane, or switched away) parks it through `screens.unmount` rather than
 * disposing it, so its scrollback survives. React runs this cleanup before the next pane's
 * effect, so the screen is parked before it mounts again. */
function ScreenHost({
  tabId,
  id,
  cols,
  rows,
  screens,
  autoFocus,
}: {
  tabId: string;
  /** The terminal's id: the key `TerminalScreens` holds the screen and its stream under. */
  id: string;
  /** The pty's size as the list has it. */
  cols: number;
  rows: number;
  screens: TerminalScreens;
  autoFocus: boolean;
}): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  // Read at mount and focus only: a new row alone sends nothing.
  const size = useRef({ cols, rows });
  size.current = { cols, rows };
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    screens.mount(id, host);
    screens.fit(id);
    const claim = () => screens.claim(id, size.current);
    claim();
    host.addEventListener("focusin", claim);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => screens.fit(id));
    observer?.observe(host);
    return () => {
      observer?.disconnect();
      host.removeEventListener("focusin", claim);
      screens.unmount(id);
    };
  }, [id, screens]);
  // Separate from the mount effect so a later autoFocus change focuses without a remount.
  useEffect(() => {
    if (autoFocus) screens.focus(id);
  }, [autoFocus, id, screens]);
  return <div className="terminal-pane-host" data-terminal-tab={tabId} ref={hostRef} />;
}

/** The ended terminal's notice. Start again is the caller's action; this holds only the wait and
 * a refusal's words, and a refusal changes nothing else. The title and exit text are the
 * program's own, so they render as text only. */
function EndedBanner({
  tabId,
  row,
  onStartAgain,
  onClose,
}: {
  tabId: string;
  row: TerminalRow;
  onStartAgain: () => Promise<StartTerminalResult | null>;
  onClose: () => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function startAgain() {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await onStartAgain();
    setBusy(false);
    if (result && "code" in result) setRefusal(result.code);
  }

  return (
    <div className="terminal-ended" data-terminal-tab={tabId}>
      <p>
        {row.exit_code === null
          ? tf("terminals.ended_unknown", { title: row.title })
          : tf("terminals.ended", { title: row.title, code: row.exit_code })}
      </p>
      <button type="button" className="btn go sm" disabled={busy} onClick={() => void startAgain()}>
        {busy ? t("terminals.starting") : t("terminals.again")}
      </button>
      <button type="button" className="btn alt sm" disabled={busy} onClick={onClose}>
        {tf("terminals.close", { title: row.title })}
      </button>
      {refusal !== null && <p role="alert">{refusalWords(refusal)}</p>}
    </div>
  );
}
