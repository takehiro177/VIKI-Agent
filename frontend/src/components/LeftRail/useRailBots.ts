/**
 * `useRailBots`: the left rail's Bots list. `GET /api/v2/bots` covers every vault and the caller
 * filters by the active one, so a refresh (focus, vault change, new refresh key, retry) keeps the
 * list on screen until its own answer arrives, and a failed refresh keeps the last good list. Only
 * a new client object drops the list, because it belongs to the old client. No timer: the reads
 * are the triggers and nothing else.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";

export type RailBotsRead = "loading" | "ready" | "failed";

interface Held {
  api: BotsApi;
  bots: BotRow[] | null;
  read: RailBotsRead;
}

export function useRailBots(
  api: BotsApi | null | undefined,
  vaultId: string | null | undefined,
  refreshKey: string,
): { bots: BotRow[] | null; read: RailBotsRead; retry(): void } {
  // Tagged with its client, so a new client reads as empty in the very render that receives it.
  const [held, setHeld] = useState<Held | null>(null);
  const refreshRef = useRef<(() => void) | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new vault or refresh key re-reads the list
  useEffect(() => {
    if (!api) return;
    let pending: AbortController | undefined;
    function refresh() {
      pending?.abort();
      const request = new AbortController();
      pending = request;
      api?.list(request.signal).then(
        (list) => {
          if (request.signal.aborted || !api) return;
          setHeld({ api, bots: list.bots, read: "ready" });
        },
        () => {
          if (request.signal.aborted || !api) return;
          setHeld((was) => ({
            api,
            bots: was?.api === api ? was.bots : null,
            read: "failed",
          }));
        },
      );
    }
    refreshRef.current = refresh;
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      pending?.abort();
      window.removeEventListener("focus", refresh);
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [api, vaultId, refreshKey]);

  const retry = useCallback(() => {
    refreshRef.current?.();
  }, []);

  if (!api || held?.api !== api) return { bots: null, read: "loading", retry };
  return { bots: held.bots, read: held.read, retry };
}
