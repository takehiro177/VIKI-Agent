/** New interactive sessions use the Bot's choice. Existing sessions keep their binding. */
import { useRef, useState } from "react";
import { en, type Key } from "../../i18n";
import { t } from "../../i18n/t";
import type { AgentAccount } from "../../state/agentAccount";
import { codexModelOption } from "../../state/chatAgents";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { AgentIcon } from "../AgentMark/AgentMark";
import { AccountMessage } from "../Cards/AccountSignIn";
import "./BotAgent.css";

const KEY = "bots.codex";
const MODELS = "bots.codex_models";

type CodexPick = { model: string; effort: string | null };

function readModels(raw: unknown): ReadonlyMap<string, CodexPick> | null {
  if (typeof raw !== "string") return null;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const choices = new Map<string, CodexPick>();
    for (const [id, pick] of Object.entries(value)) {
      if (
        !pick ||
        typeof pick !== "object" ||
        !("model" in pick) ||
        typeof pick.model !== "string" ||
        !pick.model ||
        !("effort" in pick) ||
        !(pick.effort === null || typeof pick.effort === "string")
      )
        return null;
      choices.set(id, { model: pick.model, effort: pick.effort });
    }
    return choices;
  } catch {
    return null;
  }
}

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
  account: AgentAccount | null;
  codexModels?: ReadonlyMap<string, CodexPick> | null;
  chooseModel?(id: string, value: CodexPick | null): Promise<void>;
  openProviders(): void;
  choose(id: string, codex: boolean): Promise<void>;
}

export function useBotAgents(
  store: ShellStore,
  snapshot: ShellSnapshot,
  account: AgentAccount | null,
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
  const codexModels = settings.keys[MODELS] ? readModels(settings.effective[MODELS]) : undefined;

  async function save(
    id: string,
    change: (
      current: NonNullable<ShellSnapshot["settings"]>["effective"],
    ) => Record<string, string> | null,
  ) {
    if (!writable || saving.current) return;
    saving.current = true;
    setPending(id);
    setFailed(null);
    try {
      const current = store.getSnapshot().settings;
      if (!current || current.read_only) throw new Error("Settings unavailable");
      const patch = change(current.effective);
      if (patch) await store.patch(patch);
    } catch {
      setFailed(id);
      await store.refreshSettings();
    } finally {
      saving.current = false;
      setPending(null);
    }
  }

  return {
    ids,
    writable,
    pending,
    failed,
    account,
    openProviders,
    ...(codexModels !== undefined ? { codexModels } : {}),
    async choose(id, codex) {
      if (codex && !account) return;
      await save(id, (current) => {
        const latest = readIds(current[KEY]);
        if (!latest) throw new Error("Invalid Bot agent setting");
        if (latest.includes(id) === codex) return null;
        return {
          // Sorted, as the server stores it.
          [KEY]: JSON.stringify(
            codex ? [...latest, id].sort() : latest.filter((row) => row !== id),
          ),
        };
      });
    },
    async chooseModel(id, value) {
      if (!codexModels) return;
      await save(id, (current) => {
        const latest = readModels(current[MODELS]);
        if (!latest || !readIds(current[KEY])?.includes(id))
          throw new Error("Bot settings changed");
        const shown = codexModels.get(id);
        const saved = latest.get(id);
        if (shown?.model !== saved?.model || shown?.effort !== saved?.effort)
          throw new Error("Bot model settings changed");
        const choices = new Map(latest);
        if (value) choices.set(id, value);
        else choices.delete(id);
        return { [MODELS]: JSON.stringify(Object.fromEntries(choices)) };
      });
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
        <span role="alert">
          Couldn't save these Bot settings. Check the selection and try again.
        </span>
      )}
    </div>
  );
}

export function ClaudeProfileHint({ connectionFailed = false }: { connectionFailed?: boolean }) {
  return (
    <p className="bot-agent-hint">
      Claude Code changes update the shared profile in every vault. A saved connection sends Bot
      chat data to its provider. Routines use native models.
      {connectionFailed && <> {t("profiles.model.connectionFailed")}</>}
    </p>
  );
}

export function BotAgentHint({
  agents,
  codex,
  claudeProfile,
}: {
  agents: BotAgents;
  codex: boolean;
  claudeProfile?: boolean;
}) {
  const { account } = agents;
  const status = account?.status;
  const needsSetup =
    account?.error || (status && (status.state !== "ready" || status.login_pending));
  return (
    <div className="bot-agent-hint">
      <p>
        Choices save immediately for new conversations and task threads. Existing chats keep their
        settings. Routines and automatic card runs use Claude Code.
      </p>
      {claudeProfile && <ClaudeProfileHint />}
      {(codex || account) && (
        <p>
          New Codex Bot chats start with Full access. Codex can edit files, run commands and use the
          network without asking. Change permissions in the chat header.
        </p>
      )}
      {codex && !account && <p role="alert">Codex is unavailable in this window.</p>}
      {codex && account && needsSetup && (
        <p>
          <AccountMessage agent="codex" account={account} />{" "}
          <button type="button" className="btn txt sm" onClick={agents.openProviders}>
            Open Providers
          </button>
        </p>
      )}
    </div>
  );
}

// Match Claude's labels for shared levels while keeping Codex's own list and wire values.
function levelLabel(level: string): string {
  const key = `profiles.effort.${level}` as Key;
  return Object.hasOwn(en, key) ? t(key) : level;
}

export function CodexBotFields({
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
  const { account, codexModels, chooseModel } = agents;
  const saved = codexModels?.get(id);
  const status = account?.status;
  const ready =
    status?.state === "ready" && !status.login_pending && !account?.error && !account?.busy;
  const models = ready ? status.models : [];
  const selected = codexModelOption(models, saved?.model ?? null);
  const efforts = selected?.reasoning_efforts ?? [];
  const missingModel = !!saved && !selected;
  const missingEffort = !!saved?.effort && !efforts.includes(saved.effort);
  const locked =
    disabled || !agents.writable || agents.pending !== null || !codexModels || !chooseModel;
  const defaultModel = codexModelOption(models, null);
  return (
    <>
      <div className="profile-agent">
        <dt>Model</dt>
        <dd>
          <select
            aria-label={`Model for ${name}`}
            className="settings-select"
            value={saved?.model ?? ""}
            disabled={locked || (!models.length && !saved)}
            onChange={(event) =>
              void chooseModel?.(
                id,
                event.target.value ? { model: event.target.value, effort: null } : null,
              )
            }
          >
            <option value="">
              {defaultModel ? `Codex default (${defaultModel.label})` : "Codex default"}
            </option>
            {missingModel && (
              <option value={saved.model} disabled>
                {saved.model}
                {ready ? " (unavailable)" : ""}
              </option>
            )}
            {models.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label || m.value}
              </option>
            ))}
          </select>
          {codexModels === null && (
            <span role="alert">Couldn't read the saved models. Reload settings.</span>
          )}
          {ready && !models.length && (
            <span role="status">
              No Codex models found.{" "}
              <button type="button" className="btn txt sm" onClick={account?.check}>
                Check again
              </button>
            </span>
          )}
          {ready && missingModel && (
            <span role="alert">Choose an available model before starting a new chat.</span>
          )}
        </dd>
      </div>
      <div className="profile-agent">
        <dt>Thinking level</dt>
        <dd>
          <select
            className="settings-select"
            aria-label={`Thinking level for ${name}`}
            value={saved?.effort ?? ""}
            disabled={locked || !selected || (!efforts.length && !missingEffort)}
            onChange={(event) => {
              if (selected)
                void chooseModel?.(id, {
                  model: selected.value,
                  effort: event.target.value || null,
                });
            }}
          >
            <option value="">
              {selected?.default_reasoning_effort
                ? `Model default (${levelLabel(selected.default_reasoning_effort)})`
                : "Model default"}
            </option>
            {missingEffort && (
              <option value={saved?.effort ?? ""} disabled>
                {saved?.effort}
                {ready ? " (unavailable)" : ""}
              </option>
            )}
            {efforts.map((level) => (
              <option key={level} value={level}>
                {levelLabel(level)}
              </option>
            ))}
          </select>
          {ready && !missingModel && missingEffort && (
            <span role="alert">Choose a supported thinking level.</span>
          )}
        </dd>
      </div>
    </>
  );
}
