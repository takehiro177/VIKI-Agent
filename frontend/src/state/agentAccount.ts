import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountStatus, AskedAccountApi } from "../clients/app/accountApi";

type Action = "check" | "sign_in" | "cancel";
export interface AgentAccount {
  status: AccountStatus | null;
  busy: boolean;
  error: Action | null;
  check(): void;
  signIn(): void;
  cancel(): void;
}

/** Reads the account when `active` starts, and again when its reason changes. */
export function useAgentAccount(
  api: AskedAccountApi | undefined,
  active: boolean | "limit",
  refreshOn?: object | null,
): AgentAccount {
  const [lastStatus, setStatus] = useState<{ api: AskedAccountApi; value: AccountStatus } | null>(
    null,
  );
  const [lastError, setError] = useState<{ api: AskedAccountApi; value: Action } | null>(null);
  // A disabled client keeps its last answer. A replacement must supply its own.
  const status = lastStatus && (!api || lastStatus.api === api) ? lastStatus.value : null;
  const error = lastError && (!api || lastError.api === api) ? lastError.value : null;
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const watchingLogin = useRef(false);

  const run = useCallback(
    async (action: Action) => {
      if (!api || request.current) return;
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      setBusy(true);
      setError(null);
      try {
        if (action === "sign_in") {
          await api.startLogin(signal);
          if (signal.aborted) return;
          watchingLogin.current = true;
          setStatus({ api, value: { state: "signed_out", models: [], login_pending: true } });
        } else if (action === "cancel") {
          await api.cancelLogin(signal);
          if (signal.aborted) return;
          watchingLogin.current = false;
          setStatus({ api, value: { state: "signed_out", models: [], login_pending: false } });
        }
        const next = await api.status(signal);
        if (signal.aborted) return;
        // Show a failed attempt once in windows that started or observed it.
        if (watchingLogin.current && next.login_failed) setError({ api, value: "sign_in" });
        watchingLogin.current = next.login_pending;
        setStatus({ api, value: next });
      } catch {
        if (signal.aborted) return;
        // A sign-in under way is watched on: its status is what keeps the next check coming.
        if (action === "check" && !watchingLogin.current) setStatus(null);
        setError({ api, value: action });
      } finally {
        if (request.current === controller) {
          request.current = null;
          setBusy(false);
        }
      }
    },
    [api],
  );

  useEffect(() => {
    if (!api) return;
    return () => {
      if (request.current) {
        request.current.abort();
        request.current = null;
        setBusy(false);
      }
      watchingLogin.current = false;
    };
  }, [api]);

  useEffect(() => {
    if (active) void run("check");
  }, [active, run]);

  useEffect(() => {
    if (active && refreshOn) void run("check");
  }, [active, refreshOn, run]);

  const pending = status?.login_pending;
  useEffect(() => {
    if (!active || !pending) return;
    const check = () => void run("check");
    const poll = window.setInterval(check, 2_000);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener("focus", check);
    };
  }, [active, pending, run]);

  return {
    status,
    busy,
    error,
    check: () => void run("check"),
    signIn: () => void run("sign_in"),
    cancel: () => void run("cancel"),
  };
}
