/** Shared clipboard control. Its accessible name stays fixed while the visible button reports
 * success or failure. Fenced code blocks read the rendered code at click time. */
import { type ReactElement, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import "./Copy.css";

export interface CopyButtonProps {
  /** Read at click time so streaming content stays current. */
  getText: () => string;
  /** The accessible name. The visible label stays "Copy". */
  label: string;
  /** Defaults to the quiet `copy-btn` look; a caller sitting among ordinary `.btn` controls
   * (the Providers page's setup commands) passes its own classes instead. */
  className?: string;
}

type Status = "idle" | "done" | "failed";

const VISIBLE_TEXT: Readonly<Record<Status, string>> = {
  idle: "Copy",
  done: "Copied",
  failed: "Copy failed",
};

/** How long the confirmation (or refusal) stays up before the control goes quiet again on its
 * own — long enough to read, short enough that it never reads as a permanent second label. */
const SETTLE_MS = 2000;

export function CopyButton({
  getText,
  label,
  className = "copy-btn",
}: CopyButtonProps): ReactElement {
  const [status, setStatus] = useState<Status>("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The control can unmount before its status resets.
  useEffect(() => () => clearTimeout(timerRef.current), []);

  function settle(next: Status): void {
    clearTimeout(timerRef.current);
    flushSync(() => setStatus(next));
    timerRef.current = setTimeout(() => flushSync(() => setStatus("idle")), SETTLE_MS);
  }

  function handleClick(): void {
    let text: string;
    try {
      text = getText();
    } catch {
      settle("failed");
      return;
    }
    // The METHOD, not the object. `navigator.clipboard` exists in contexts that do not expose
    // writeText, and a test double is free to provide the object with nothing on it — in both
    // cases `!navigator.clipboard` is false and the call below throws synchronously, out of the
    // click handler, which is the one thing the contract says must never happen.
    const write = navigator.clipboard?.writeText;
    if (typeof write !== "function") {
      settle("failed"); // no permission, no secure context, or nothing to call
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => settle("done"),
      () => settle("failed"), // the user denied the permission, or focus moved away mid-click
    );
  }

  return (
    <button type="button" className={className} aria-label={label} onClick={handleClick}>
      {VISIBLE_TEXT[status]}
    </button>
  );
}
