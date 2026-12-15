import { useEffect, useState } from "react";
import type {
  CodexLimits,
  CodexProviderApi,
  CodexWindow,
} from "../../clients/app/codexProviderApi";
import { UsageWindows } from "./PlanLimitMeter";

function planWindow(value: CodexWindow | null) {
  return value && { utilization: value.used_percent / 100, resets_at: value.resets_at };
}

const REFRESH_MS = 60_000;

/** A visible Codex chat refreshes its account-wide reading after each reply and on focus. */
export function CodexLimitMeter({ api }: { api: CodexProviderApi }) {
  const [limit, setLimit] = useState<CodexLimits | null>(null);
  useEffect(() => {
    let request: AbortController | null = null;
    function check() {
      if (request || document.hidden) return;
      const controller = new AbortController();
      request = controller;
      // A different window may have started a new sign-in.
      setLimit(null);
      void api.limits(controller.signal).then(
        (value) => {
          request = null;
          if (!controller.signal.aborted) setLimit(value);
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
    limit && (
      <UsageWindows
        agent="codex"
        five={planWindow(limit.five_hour_limit)}
        week={planWindow(limit.weekly_limit)}
      />
    )
  );
}
