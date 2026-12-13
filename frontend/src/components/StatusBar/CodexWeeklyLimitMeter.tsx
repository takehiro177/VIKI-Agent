import { useEffect, useState } from "react";
import type { CodexProviderApi, CodexWeeklyLimit } from "../../clients/app/codexProviderApi";
import { tf } from "../../i18n/t";
import { AgentIcon } from "../AgentMark/AgentMark";
import { formatT } from "./PlanLimitMeter";

const REFRESH_MS = 60_000;

/** A visible Codex chat refreshes its account-wide reading after each reply and on focus. */
export function CodexWeeklyLimitMeter({ api }: { api: CodexProviderApi }) {
  const [limit, setLimit] = useState<CodexWeeklyLimit | null>(null);
  useEffect(() => {
    let request: AbortController | null = null;
    function check() {
      if (request || document.hidden) return;
      const controller = new AbortController();
      request = controller;
      setLimit(null);
      void api.weeklyLimit(controller.signal).then(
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

  const nowMs = Date.now();
  const resetMs = limit?.resets_at ? limit.resets_at * 1000 : null;
  if (limit === null || (resetMs !== null && resetMs <= nowMs)) return null;
  return (
    <span className="statusbar-limit">
      <AgentIcon agent="codex" size={14} />
      {tf("codex.limit.weekly", { percent: limit.used_percent })}
      {resetMs !== null && (
        <>
          {" · "}
          <time dateTime={new Date(resetMs).toISOString()}>
            {tf("codex.limit.reset", { time: formatT(resetMs, nowMs) })}
          </time>
        </>
      )}
    </span>
  );
}
