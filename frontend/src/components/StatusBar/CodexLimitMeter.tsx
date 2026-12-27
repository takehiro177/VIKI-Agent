import { useEffect, useState } from "react";
import type { CodexProviderApi, CodexWindow } from "../../clients/app/codexProviderApi";
import { UsageWindows } from "./PlanLimitMeter";

const REFRESH_MS = 60_000;

/** A visible Codex chat refreshes its account-wide reading on every `refreshKey` change, each
 * minute and on focus. The last reading stays until a new one answers. */
export function CodexLimitMeter({
  api,
  refreshKey,
}: {
  api: CodexProviderApi;
  refreshKey?: unknown;
}) {
  const [reading, setReading] = useState<{
    api: CodexProviderApi;
    weekly: CodexWindow | null;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the caller's reload signal, not a value this effect's body reads.
  useEffect(() => {
    let request: AbortController | null = null;
    function check() {
      if (request || document.hidden) return;
      const controller = new AbortController();
      request = controller;
      void api.limits(controller.signal).then(
        (value) => {
          request = null;
          if (!controller.signal.aborted) setReading({ api, weekly: value.weekly_limit });
        },
        () => {
          request = null;
        },
      );
    }
    check();
    const poll = window.setInterval(check, REFRESH_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      request?.abort();
      window.clearInterval(poll);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [api, refreshKey]);

  // Another account's client: its predecessor's reading is not this account's.
  const weekly = reading?.api === api ? reading.weekly : null;
  return (
    weekly && (
      <UsageWindows
        agent="codex"
        week={{ utilization: weekly.used_percent / 100, resets_at: weekly.resets_at }}
      />
    )
  );
}
