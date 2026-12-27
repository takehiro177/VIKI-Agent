/**
 * `useRailBots`: the left rail's Bots list. `GET /api/v2/bots` covers every vault and the caller
 * filters by the active one, so a refresh (focus, vault change, new refresh key, retry) keeps the
 * list on screen until its own answer arrives, and a failed refresh keeps the last good list. Only
 * a new client object drops the list, because it belongs to the old client. A visible rail polls while the Bots page is not already doing the same.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BotProject, BotRow, BotsApi } from "../../clients/messaging/botsApi";

export type RailBotsRead = "loading" | "ready" | "failed";

interface Held {
  api: BotsApi;
  bots: BotRow[] | null;
  projects?: BotProject[] | undefined;
  read: RailBotsRead;
}

export function useRailBots(
  api: BotsApi | null | undefined,
  vaultId: string | null | undefined,
  refreshKey: string,
  auto = true,
): {
  bots: BotRow[] | null;
  /** The registered projects of the same read. */
  projects?: BotProject[] | undefined;
  read: RailBotsRead;
  retry(): void;
} {
  // Tagged with its client, so a new client reads as empty in the very render that receives it.
  const [held, setHeld] = useState<Held | null>(null);
  const automatic = useRef(auto);
  automatic.current = auto;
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
          setHeld({ api, bots: list.bots, projects: list.projects, read: "ready" });
        },
        () => {
          if (request.signal.aborted || !api) return;
          setHeld((was) => ({
            api,
            bots: was?.api === api ? was.bots : null,
            projects: was?.api === api ? was.projects : undefined,
            read: "failed",
          }));
        },
      );
    }
    refreshRef.current = refresh;
    refresh();
    const visible = () => {
      if (automatic.current && !document.hidden) refresh();
    };
    window.addEventListener("focus", visible);
    const timer = window.setInterval(visible, 30_000);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", visible);
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [api, vaultId, refreshKey]);

  const retry = useCallback(() => {
    refreshRef.current?.();
  }, []);

  if (!api || held?.api !== api) return { bots: null, read: "loading", retry };
  return { bots: held.bots, projects: held.projects, read: held.read, retry };
}
