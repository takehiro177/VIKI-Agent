import { useCallback, useEffect, useRef, useState } from "react";
import type { CodexProviderApi, CodexStatus } from "../clients/app/codexProviderApi";

type Action = "check" | "sign_in" | "cancel";
export interface CodexAccount {
  status: CodexStatus | null;
  busy: boolean;
  error: Action | null;
  check(): void;
  signIn(): void;
  cancel(): void;
}

export function useCodexProvider(
  api: CodexProviderApi | undefined,
  active: boolean,
  refreshOn?: object | null,
): CodexAccount {
  const [status, setStatus] = useState<CodexStatus | null>(null);
  const [error, setError] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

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
          setStatus({ state: "signed_out", models: [], login_pending: true });
        } else if (action === "cancel") {
          await api.cancelLogin(signal);
          if (signal.aborted) return;
          setStatus({ state: "signed_out", models: [], login_pending: false });
        }
        const next = await api.status(signal);
        if (!signal.aborted) setStatus(next);
      } catch {
        if (signal.aborted) return;
        if (action === "check") setStatus(null);
        setError(action);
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
      request.current?.abort();
      request.current = null;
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
