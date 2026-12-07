/**
 * The Explorer's read key: a counter the Explorer's sources read against (0 = never read).
 * Nothing here reads or arms a timer. The key moves once when `shown` turns true, then once per
 * `view` or `cue` change while shown; changes made while hidden add nothing beyond the read on
 * show, and a null view (no enabled view) never moves it.
 */

import { useEffect, useRef, useState } from "react";

export interface ExplorerReadsInput {
  shown: boolean;
  view: string | null;
  /** App's `replyLanded`-based cue for the chat in front. */
  cue: string;
}

export function useExplorerReads({ shown, view, cue }: ExplorerReadsInput): number {
  const [key, setKey] = useState(0);
  // What the last bump read; cleared while hidden so every show reads once.
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (!shown) {
      last.current = null;
      return;
    }
    if (view === null) return;
    const sig = `${view}\n${cue}`;
    if (last.current === sig) return;
    last.current = sig;
    setKey((k) => k + 1);
  }, [shown, view, cue]);

  return key;
}
