/** Settings > Providers: one button that runs each installed CLI's own updater. The server owns
 * the run, so this card only reads it (every 2 s while it runs) and can be left and reopened. */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CliAgent, CliStatus, CliUpdatesApi } from "../../clients/app/cliUpdatesApi";
import type { ProviderReadiness } from "../../clients/app/shellApi";
import { t, tf } from "../../i18n/t";
import type { CodexAccount } from "../../state/codexProvider";
import type { ShellStore } from "../../state/shell";
import { CopyButton } from "../Conversation/Copy";

export interface CliUpdatesCardProps {
  api: CliUpdatesApi;
  store: ShellStore;
  provider: ProviderReadiness | null;
  codexAccount?: CodexAccount | undefined;
}

function agentName(id: CliAgent["id"]): string {
  return id === "claude" ? t("workspaces.provider.cli") : t("chat.agent.codex");
}

function isNewer(latest: string, version: string): boolean {
  if (!latest || !version) return false;
  const installed = version.split(".").map(Number);
  for (const [index, part] of latest.split(".").map(Number).entries()) {
    const other = installed[index] ?? 0;
    if (part !== other) return part > other;
  }
  return false;
}

/** The sentence announced for this row, and whether the command belongs under it. */
function outcome(row: CliAgent): { message: string; command: boolean } {
  const agent = agentName(row.id);
  switch (row.state) {
    case "waiting":
      return { message: t("cliUpdates.waiting"), command: false };
    case "updating":
      return { message: t("cliUpdates.updating"), command: false };
    case "updated":
      return {
        message: tf(row.previous ? "cliUpdates.updated" : "cliUpdates.updated_to", {
          previous: row.previous,
          version: row.version,
        }),
        command: false,
      };
    case "unchanged":
      return { message: t("cliUpdates.unchanged"), command: false };
    case "failed": {
      const reason =
        row.reason === "locked" || row.reason === "timeout" || row.reason === "offline"
          ? row.reason
          : "other";
      return { message: tf(`cliUpdates.failed.${reason}`, { agent }), command: true };
    }
    case "broken":
      return { message: tf("cliUpdates.broken", { agent }), command: true };
    case "idle":
      return { message: "", command: false };
  }
}

function Command({ agent, command }: { agent: string; command: string }) {
  if (!command) return null;
  return (
    <div className="providers-command">
      <code className="mono">{command}</code>
      <CopyButton
        className="btn txt sm"
        label={tf("providers.copy", { method: agent })}
        getText={() => command}
      />
    </div>
  );
}

function AgentResult({ row }: { row: CliAgent }) {
  if (row.plan === "missing") return <>{t("cliUpdates.missing")}</>;
  const agent = agentName(row.id);
  const result = outcome(row);
  const showOutput = row.output !== "" && ["unchanged", "failed", "broken"].includes(row.state);
  return (
    <>
      {row.version ? (
        <div className="mono">
          {isNewer(row.latest, row.version)
            ? tf("cliUpdates.newer", { version: row.version, latest: row.latest })
            : row.version}
        </div>
      ) : null}
      <div role="status">{result.message}</div>
      {result.command ? <Command agent={agent} command={row.command} /> : null}
      {row.plan === "command" ? (
        <>
          <div>{t(row.command ? "cliUpdates.command" : "cliUpdates.command_unknown")}</div>
          <Command agent={agent} command={row.command} />
        </>
      ) : null}
      {showOutput ? (
        <details>
          <summary>{t("cliUpdates.output")}</summary>
          <pre className="mono">{row.output}</pre>
        </details>
      ) : null}
    </>
  );
}

export function CliUpdatesCard({ api, store, provider, codexAccount }: CliUpdatesCardProps) {
  const titleId = useId();
  const reasonId = useId();
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const request = useRef<AbortController | null>(null);
  const wasRunning = useRef<boolean | null>(null);
  const account = useRef(codexAccount);
  account.current = codexAccount;

  const run = useCallback(
    async (action: "status" | "updateAll") => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      if (action === "updateAll") {
        setStarting(true);
        setFailed(false);
      }
      try {
        const next = await api[action](controller.signal);
        if (controller.signal.aborted) return;
        // A started run counts as running, so one that is already over still refreshes.
        const before = action === "updateAll" ? true : wasRunning.current;
        wasRunning.current = next.running;
        setStatus(next);
        setFailed(false);
        if (
          !next.running &&
          (before === true || (before === null && next.agents.some((a) => a.state === "updated")))
        ) {
          void store.refreshCapabilities();
          account.current?.check();
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (request.current === controller) {
          request.current = null;
          setStarting(false);
        }
      }
    },
    [api, store],
  );

  useEffect(() => {
    void run("status");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [run]);

  const running = status?.running === true;
  useEffect(() => {
    if (!running) return;
    const poll = window.setInterval(() => void run("status"), 2_000);
    return () => window.clearInterval(poll);
  }, [running, run]);

  const none = status !== null && !status.agents.some((row) => row.plan === "update");
  const off = running || starting || none || (status === null && !failed);

  return (
    <section className="settings-card cli-updates" aria-labelledby={titleId}>
      <div className="settings-card-head">
        <h3 id={titleId} className="settings-card-title">
          {t("cliUpdates.title")}
        </h3>
        <div className="settings-actions">
          <button
            type="button"
            className="btn go sm"
            aria-disabled={off}
            aria-describedby={none ? reasonId : undefined}
            onClick={() => {
              if (!off) void run("updateAll");
            }}
          >
            {t(running || starting ? "cliUpdates.updating_all" : "cliUpdates.update_all")}
          </button>
        </div>
      </div>
      <p>{t("cliUpdates.intro")}</p>
      {provider?.source === "bundled" ? (
        <p>{tf("cliUpdates.sdk_copy", { version: provider.version || "—" })}</p>
      ) : null}
      {status === null && !failed ? <p>{t("cliUpdates.checking")}</p> : null}
      {running ? <p>{t("cliUpdates.running")}</p> : null}
      {none ? <p id={reasonId}>{t("cliUpdates.none")}</p> : null}
      {status ? (
        <dl className="settings-facts">
          {status.agents.map((row) => (
            <div key={row.id}>
              <dt>{agentName(row.id)}</dt>
              <dd>
                <AgentResult row={row} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {failed ? (
        <p className="settings-error" role="alert">
          {t("cliUpdates.unreachable")}
        </p>
      ) : null}
    </section>
  );
}
