/** New interactive sessions use the Bot's choice. Existing sessions keep their binding. */
import { useRef, useState } from "react";
import type { CodexAccount } from "../../state/codexProvider";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { AgentIcon } from "../AgentMark/AgentMark";
import { CodexAccountMessage } from "../Cards/CodexSignIn";
import "./BotAgent.css";

const KEY = "bots.codex";

function readIds(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every((id) => typeof id === "string") ? value : null;
  } catch {
    return null;
  }
}

export function botUsesCodex(snapshot: ShellSnapshot, id: string): boolean {
  return readIds(snapshot.settings?.effective[KEY])?.includes(id) ?? false;
}

export interface BotAgents {
  ids: readonly string[] | null;
  writable: boolean;
  pending: string | null;
  failed: string | null;
  account: CodexAccount | null;
  openProviders(): void;
  choose(id: string, codex: boolean): Promise<void>;
}

export function useBotAgents(
  store: ShellStore,
  snapshot: ShellSnapshot,
  account: CodexAccount | null,
  openProviders: () => void,
): BotAgents | null {
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const saving = useRef(false);
  const settings = snapshot.settings;
  if (!settings?.keys[KEY]) return null;
  const ids = readIds(settings.effective[KEY]);
  // Keep a way back to Claude Code even when this window can't start Codex.
  if (!account && ids?.length === 0) return null;
  const writable = ids !== null && !settings.read_only && !!settings.values && !snapshot.recovery;
  return {
    ids,
    writable,
    pending,
    failed,
    account,
    openProviders,
    async choose(id, codex) {
      if (!writable || saving.current || (codex && !account)) return;
      saving.current = true;
      setPending(id);
      setFailed(null);
      try {
        const latest = readIds(store.getSnapshot().settings?.effective[KEY]);
        if (!latest) throw new Error("Invalid Bot agent setting");
        if (latest.includes(id) === codex) return;
        await store.patch({
          [KEY]: JSON.stringify(codex ? [...latest, id] : latest.filter((row) => row !== id)),
        });
      } catch {
        setFailed(id);
        await store.refreshSettings();
      } finally {
        saving.current = false;
        setPending(null);
      }
    },
  };
}

export function BotAgentSelect({
  agents,
  id,
  name,
  disabled,
}: {
  agents: BotAgents;
  id: string;
  name: string;
  disabled?: boolean;
}) {
  if (!agents.ids)
    return <span role="alert">Couldn't read the saved Bot agents. Reload settings.</span>;
  const agent = agents.ids.includes(id) ? "codex" : "claude";
  return (
    <div className="bot-agent">
      <div className="bot-agent-picker">
        <AgentIcon agent={agent} />
        <select
          aria-label={`Agent for ${name}`}
          className="settings-select"
          value={agent}
          disabled={disabled || !agents.writable || agents.pending !== null}
          onChange={(event) => void agents.choose(id, event.target.value === "codex")}
        >
          <option value="claude">Claude Code</option>
          <option value="codex" disabled={!agents.account}>
            Codex
          </option>
        </select>
      </div>
      {agents.pending === id && <span role="status">Saving…</span>}
      {agents.failed === id && (
        <span role="alert">Couldn't save this agent. Check the selection and try again.</span>
      )}
    </div>
  );
}

export function BotAgentHint({ agents, codex }: { agents: BotAgents; codex: boolean }) {
  const { account } = agents;
  const status = account?.status;
  const needsSetup =
    account?.error || (status && (status.state !== "ready" || status.login_pending));
  return (
    <div className="bot-agent-hint">
      <p>
        Use New conversation or New task thread to switch. Existing chats keep their agent,
        including when they receive a card. Routines and automatic card runs use Claude Code.
      </p>
      {(codex || account) && (
        <p>
          New Codex Bot chats start with Full access. Codex can edit files, run commands and use the
          network without asking. Change permissions in the chat header.
        </p>
      )}
      {codex && !account && <p role="alert">Codex is unavailable in this window.</p>}
      {codex && account && needsSetup && (
        <p>
          <CodexAccountMessage account={account} />{" "}
          <button type="button" className="btn txt sm" onClick={agents.openProviders}>
            Open Providers
          </button>
        </p>
      )}
    </div>
  );
}
