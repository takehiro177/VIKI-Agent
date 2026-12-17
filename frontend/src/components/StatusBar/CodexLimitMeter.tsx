import { useEffect, useState } from "react";
import type { CodexProviderApi, CodexWindow } from "../../clients/app/codexProviderApi";
import { UsageWindows } from "./PlanLimitMeter";

const REFRESH_MS = 60_000;

/** A visible Codex chat refreshes its account-wide reading after each reply and on focus. */
export function CodexLimitMeter({ api }: { api: CodexProviderApi }) {
  const [weekly, setWeekly] = useState<CodexWindow | null>(null);
  useEffect(() => {
    let request: AbortController | null = null;
    function check() {
      if (request || document.hidden) return;
      const controller = new AbortController();
      request = controller;
      // A different window may have started a new sign-in.
      setWeekly(null);
      void api.limits(controller.signal).then(
        (value) => {
          request = null;
          if (!controller.signal.aborted) setWeekly(value.weekly_limit);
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
  }, [api]);

  return (
    weekly && (
      <UsageWindows
        agent="codex"
        week={{ utilization: weekly.used_percent / 100, resets_at: weekly.resets_at }}
      />
    )
  );
}
