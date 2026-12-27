/** useBotRows: one read of the Bots list per api, scope and revision, aborted when one of them
 * changes or the component unmounts. */
import { useEffect, useMemo, useState } from "react";
import type { BotProject, BotRow, BotsApi } from "../../clients/messaging/botsApi";

export type BotRowsState =
  | { state: "unavailable" }
  | { state: "loading" }
  | { state: "ready"; bots: BotRow[]; projects?: BotProject[] }
  | { state: "error" };

/** A new `revision` reads again and keeps the rows until the answer, and with them the fields the
 * page has open. Another `scope` waits for rows of its own. */
export function useBotRows(
  api: Pick<BotsApi, "list"> | null | undefined,
  revision: string | number = "",
  scope = "",
): BotRowsState {
  // Returning to the same profile before the intervening read settles still makes
  // a new owner. Its previous roster cannot enable Archive while we wait.
  const owner = useMemo(() => ({ api, scope }), [api, scope]);
  const [result, setResult] = useState<{ owner: typeof owner; value: BotRowsState } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies(revision): a manual re-run trigger.
  useEffect(() => {
    const { api } = owner;
    if (!api) return;
    const controller = new AbortController();
    api.list(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted)
          setResult({
            owner,
            value: {
              state: "ready",
              bots: list.bots,
              ...(list.projects ? { projects: list.projects } : {}),
            },
          });
      },
      () => {
        if (!controller.signal.aborted) setResult({ owner, value: { state: "error" } });
      },
    );
    return () => controller.abort();
  }, [owner, revision]);
  if (!api) return { state: "unavailable" };
  return result?.owner === owner ? result.value : { state: "loading" };
}
