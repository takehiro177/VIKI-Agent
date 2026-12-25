/** useBotRows: one read of the Bots list per api, aborted when the api changes or the component unmounts. */
import { useEffect, useMemo, useState } from "react";
import type { BotProject, BotRow, BotsApi } from "../../clients/messaging/botsApi";

export type BotRowsState =
  | { state: "unavailable" }
  | { state: "loading" }
  | { state: "ready"; bots: BotRow[]; projects?: BotProject[] }
  | { state: "error" };

export function useBotRows(
  api: Pick<BotsApi, "list"> | null | undefined,
  refreshKey?: string,
  whileRefreshing: "keep" | "clear" = "keep",
): BotRowsState {
  // Returning to the same profile before the intervening read settles still starts
  // a new request. Its previous roster cannot enable Archive while we wait.
  const request = useMemo(() => ({ api, refreshKey }), [api, refreshKey]);
  const [result, setResult] = useState<{
    request: typeof request;
    value: BotRowsState;
  } | null>(null);
  useEffect(() => {
    const { api } = request;
    if (!api) return;
    const controller = new AbortController();
    api.list(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted)
          setResult({
            request,
            value: {
              state: "ready",
              bots: list.bots,
              ...(list.projects ? { projects: list.projects } : {}),
            },
          });
      },
      () => {
        if (!controller.signal.aborted) setResult({ request, value: { state: "error" } });
      },
    );
    return () => controller.abort();
  }, [request]);
  if (!api) return { state: "unavailable" };
  // Settings keeps its mounted edits during a refresh. A new profile waits for its own roster.
  return result?.request.api === api && (whileRefreshing === "keep" || result.request === request)
    ? result.value
    : { state: "loading" };
}
