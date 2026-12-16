/** useBotRows: one read of the Bots list per api, aborted when the api changes or the component unmounts. */
import { useEffect, useState } from "react";
import type { BotProject, BotRow, BotsApi } from "../../clients/messaging/botsApi";

export type BotRowsState =
  | { state: "unavailable" }
  | { state: "loading" }
  | { state: "ready"; bots: BotRow[]; projects?: BotProject[] }
  | { state: "error" };

export function useBotRows(
  api: Pick<BotsApi, "list"> | null | undefined,
  refreshKey?: string,
): BotRowsState {
  const [result, setResult] = useState<{ api: Pick<BotsApi, "list">; value: BotRowsState } | null>(
    null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh launch diagnostics after a settings change
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    api.list(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted)
          setResult({
            api,
            value: {
              state: "ready",
              bots: list.bots,
              ...(list.projects ? { projects: list.projects } : {}),
            },
          });
      },
      () => {
        if (!controller.signal.aborted) setResult({ api, value: { state: "error" } });
      },
    );
    return () => controller.abort();
  }, [api, refreshKey]);
  if (!api) return { state: "unavailable" };
  return result?.api === api ? result.value : { state: "loading" };
}
