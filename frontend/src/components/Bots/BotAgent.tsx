/** New interactive sessions use the Bot's choice. Existing sessions keep their binding. */
import { Fragment, useRef, useState } from "react";
import { en, type Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import type { AgentAccount } from "../../state/agentAccount";
import {
  ACCOUNT_AGENTS,
  type AccountAgent,
  agentLabel,
  CHAT_AGENTS,
  CHAT_CAPABILITIES,
  type ChatAgent,
  codexModelOption,
  hasOwnAccount,
  isChatAgent,
} from "../../state/chatAgents";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { AgentIcon } from "../AgentMark/AgentMark";
import { AccountMessage } from "../Cards/AccountSignIn";
import "./BotAgent.css";

const KEY = "bots.agents";
const MODELS = "bots.agent_models";

type ModelPick = { model: string; effort: string | null };
type AgentPicks = Partial<Record<ChatAgent, ModelPick>>;
type Accounts = Readonly<Partial<Record<AccountAgent, AgentAccount>>>;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readMap(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  try {
    const value: unknown = JSON.parse(raw);
    return object(value) ? value : null;
  } catch {
    return null;
  }
}

function readModels(raw: unknown): Map<string, AgentPicks> | null {
  const value = readMap(raw);
  if (!value) return null;
  const choices = new Map<string, AgentPicks>();
  for (const [id, row] of Object.entries(value)) {
    if (!object(row) || !Object.keys(row).length) return null;
    const picks: AgentPicks = {};
    for (const [agent, pick] of Object.entries(row)) {
      if (
        !isChatAgent(agent) ||
        CHAT_CAPABILITIES[agent].botMode === null ||
        !object(pick) ||
        Object.keys(pick).length !== 2 ||
        typeof pick.model !== "string" ||
        !pick.model ||
        !(pick.effort === null || typeof pick.effort === "string")
      )
        return null;
      picks[agent] = { model: pick.model, effort: pick.effort };
    }
    choices.set(id, picks);
  }
  return choices;
}

function readAgents(raw: unknown): Map<string, ChatAgent> | null {
  const value = readMap(raw);
  if (!value) return null;
  const picked = new Map<string, ChatAgent>();
  for (const [id, agent] of Object.entries(value)) {
    if (!isChatAgent(agent) || CHAT_CAPABILITIES[agent].botMode === null) return null;
    picked.set(id, agent);
  }
  return picked;
}

export function botAgentOf(snapshot: ShellSnapshot, id: string): ChatAgent | null {
  const picked = readAgents(snapshot.settings?.effective[KEY]);
  return picked ? (picked.get(id) ?? "claude") : null;
}

export function botsRunOn(snapshot: ShellSnapshot, agent: ChatAgent): boolean {
  if (!snapshot.settings?.keys[KEY]) return false;
  const picked = readAgents(snapshot.settings.effective[KEY]);
  return !picked || [...picked.values()].includes(agent);
}

export interface BotAgents {
  picked: ReadonlyMap<string, ChatAgent> | null;
  writable: boolean;
  pending: string | null;
  failed: string | null;
  accounts: Accounts;
  models?: ReadonlyMap<string, AgentPicks> | null;
  chooseModel?(id: string, value: ModelPick | null): Promise<void>;
  openProviders(): void;
  choose(id: string, agent: ChatAgent): Promise<void>;
}

export function useBotAgents(
  store: ShellStore,
  snapshot: ShellSnapshot,
  accounts: Accounts,
  openProviders: () => void,
): BotAgents | null {
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const saving = useRef(false);
  const settings = snapshot.settings;
  if (!settings?.keys[KEY] || !settings.keys[MODELS]) return null;
  const picked = readAgents(settings.effective[KEY]);
  // Keep a way back to Claude Code even when this window can't start another agent.
  if (
    picked?.size === 0 &&
    !ACCOUNT_AGENTS.some((agent) => CHAT_CAPABILITIES[agent].botMode !== null && accounts[agent])
  )
    return null;
  const writable =
    picked !== null && !settings.read_only && !!settings.values && !snapshot.recovery;
  const models = readModels(settings.effective[MODELS]);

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
      const { settings: current, recovery } = store.getSnapshot();
      if (!current?.keys[KEY] || !current.keys[MODELS] || current.read_only || recovery)
        throw new Error("Settings unavailable");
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
    picked,
    writable,
    pending,
    failed,
    accounts,
    openProviders,
    models,
    async choose(id, agent) {
      const { profiles, botMode } = CHAT_CAPABILITIES[agent];
      if (!profiles && (botMode === null || !hasOwnAccount(agent) || !accounts[agent])) return;
      await save(id, (current) => {
        const latest = readAgents(current[KEY]);
        if (!latest || latest.get(id) !== picked?.get(id)) throw new Error("Bot settings changed");
        if ((latest.get(id) ?? "claude") === agent) return null;
        if (profiles) latest.delete(id);
        else latest.set(id, agent);
        // Sorted, as the server stores it.
        const sorted = [...latest].sort(([a], [b]) => a.localeCompare(b));
        return { [KEY]: JSON.stringify(Object.fromEntries(sorted)) };
      });
    },
    async chooseModel(id, value) {
      const agent = picked?.get(id);
      if (!models || !agent) return;
      await save(id, (current) => {
        const latest = readModels(current[MODELS]);
        if (!latest || readAgents(current[KEY])?.get(id) !== agent)
          throw new Error("Bot settings changed");
        const shown = models.get(id)?.[agent];
        const picks = latest.get(id) ?? {};
        const saved = picks[agent];
        if (shown?.model !== saved?.model || shown?.effort !== saved?.effort)
          throw new Error("Bot model settings changed");
        if (value) picks[agent] = value;
        else delete picks[agent];
        if (Object.keys(picks).length) latest.set(id, picks);
        else latest.delete(id);
        return { [MODELS]: JSON.stringify(Object.fromEntries(latest)) };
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
  if (!agents.picked)
    return <span role="alert">Couldn't read the saved Bot agents. Reload settings.</span>;
  const agent = agents.picked.get(id) ?? "claude";
  return (
    <div className="bot-agent">
      <div className="bot-agent-picker">
        <AgentIcon agent={agent} />
        <select
          aria-label={`Agent for ${name}`}
          className="settings-select"
          value={agent}
          disabled={disabled || !agents.writable || agents.pending !== null}
          onChange={(event) => {
            const value = event.target.value;
            if (isChatAgent(value)) void agents.choose(id, value);
          }}
        >
          {CHAT_AGENTS.map((choice) => {
            const { profiles, botMode } = CHAT_CAPABILITIES[choice];
            if (!profiles && botMode === null) return null;
            return (
              <option
                key={choice}
                value={choice}
                disabled={hasOwnAccount(choice) && !agents.accounts[choice]}
              >
                {agentLabel(choice)}
              </option>
            );
          })}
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
  ids,
  claudeProfile,
}: {
  agents: BotAgents;
  ids: readonly string[];
  claudeProfile?: boolean;
}) {
  return (
    <div className="bot-agent-hint">
      <p>
        Choices save immediately for new conversations and task threads. Existing chats keep their
        settings. Routines and automatic card runs use Claude Code.
      </p>
      {claudeProfile && <ClaudeProfileHint />}
      {ACCOUNT_AGENTS.map((agent) => {
        const account = agents.accounts[agent];
        const used = ids.some((id) => agents.picked?.get(id) === agent);
        if (!used && (!account || CHAT_CAPABILITIES[agent].botMode === null)) return null;
        const status = account?.status;
        const needsSetup =
          account?.error || (status && (status.state !== "ready" || status.login_pending));
        return (
          <Fragment key={agent}>
            <p>{t(`chat.agent.bot.hint.${agent}`)}</p>
            {used && !account && (
              <p role="alert">{tf("chat.agent.bot.unavailable", { agent: agentLabel(agent) })}</p>
            )}
            {used && account && needsSetup && (
              <p>
                <AccountMessage agent={agent} account={account} />{" "}
                <button type="button" className="btn txt sm" onClick={agents.openProviders}>
                  Open Providers
                </button>
              </p>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

// Match Claude's labels for shared levels while keeping the agent's own list and wire values.
function levelLabel(level: string): string {
  const key = `profiles.effort.${level}` as Key;
  return Object.hasOwn(en, key) ? t(key) : level;
}

export function AgentBotFields({
  agent,
  agents,
  id,
  name,
  disabled,
}: {
  agent: AccountAgent;
  agents: BotAgents;
  id: string;
  name: string;
  disabled?: boolean;
}) {
  const { models: choices, chooseModel } = agents;
  const account = agents.accounts[agent];
  const saved = choices?.get(id)?.[agent];
  const status = account?.status;
  const ready =
    status?.state === "ready" && !status.login_pending && !account?.error && !account?.busy;
  const models = ready ? status.models : [];
  const selected = codexModelOption(models, saved?.model ?? null);
  const efforts = selected?.reasoning_efforts ?? [];
  const missingModel = !!saved && !selected;
  const missingEffort = !!saved?.effort && !efforts.includes(saved.effort);
  const locked =
    disabled || !agents.writable || agents.pending !== null || !choices || !chooseModel;
  const defaultModel = codexModelOption(models, null);
  const label = t(`chat.agent.bot.default.${agent}`);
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
            <option value="">{defaultModel ? `${label} (${defaultModel.label})` : label}</option>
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
          {choices === null && (
            <span role="alert">Couldn't read the saved models. Reload settings.</span>
          )}
          {ready && !models.length && (
            <span role="status">
              {tf("chat.agent.bot.no_models", { agent: agentLabel(agent) })}{" "}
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
