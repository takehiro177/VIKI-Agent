import { type ReactNode, useId } from "react";
import { t, tf } from "../../i18n/t";
import type { AgentAccount } from "../../state/agentAccount";
import {
  type AccountAgent,
  agentLabel,
  CHAT_CAPABILITIES,
  type ChatAgent,
} from "../../state/chatAgents";
import { AgentIcon } from "../AgentMark/AgentMark";
import {
  AccountCheckButton,
  AccountLoginButton,
  AccountMessage,
  needsCli,
} from "../Cards/AccountSignIn";

export function AccountCard({
  agent,
  pill,
  check,
  facts,
  children,
}: {
  agent: ChatAgent;
  pill: ReactNode;
  check: ReactNode;
  facts: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="settings-card" aria-labelledby={titleId}>
      <div className="settings-card-head">
        <h3 id={titleId} className="settings-card-title">
          <AgentIcon agent={agent} size={20} />
          {agentLabel(agent)}
        </h3>
        {pill}
        <div className="settings-actions">{check}</div>
      </div>
      {facts && <dl className="settings-facts">{facts}</dl>}
      {children}
    </section>
  );
}

export function AgentAccountCard({
  agent,
  account,
  onOpenUrl,
}: {
  agent: AccountAgent;
  account: AgentAccount;
  onOpenUrl: (url: string) => void;
}) {
  const state = account.status?.state;
  const pending = account.status?.login_pending;
  const notify = account.status?.reason === "notify";
  const status = pending
    ? t("chat.agent.account.pending")
    : state
      ? t(`chat.agent.account.${state}`)
      : tf(account.busy ? "chat.agent.account.checking" : "chat.agent.account.unknown", {
          agent: agentLabel(agent),
        });
  const login = state === "ready" ? "signed_in" : state === "signed_out" ? "signed_out" : "unknown";
  const version = account.status?.version;
  return (
    <AccountCard
      agent={agent}
      pill={
        <span
          className="settings-pill"
          data-tone={
            state === "ready" && !pending ? "ready" : needsCli(account) ? "error" : "attention"
          }
          role="status"
        >
          {status}
        </span>
      }
      check={<AccountCheckButton agent={agent} account={account} className="btn alt sm" />}
      facts={
        <>
          <div>
            <dt>{t("workspaces.provider.version")}</dt>
            <dd className="mono">{version || "—"}</dd>
          </div>
          <div>
            <dt>{t("providers.source")}</dt>
            <dd>
              {version || state === "ready" || state === "signed_out"
                ? t("providers.source.installed")
                : "—"}
            </dd>
          </div>
          <div>
            <dt>{t("workspaces.provider.login")}</dt>
            <dd>
              {pending ? t("chat.agent.account.pending") : t(`workspaces.provider.login.${login}`)}
            </dd>
          </div>
        </>
      }
    >
      <p className="provider-profile">{t(`chat.agent.account.about.${agent}`)}</p>
      {Boolean(pending || account.error || needsCli(account) || notify) && (
        <p>
          <AccountMessage agent={agent} account={account} />
        </p>
      )}
      <div className="settings-actions">
        <AccountLoginButton agent={agent} account={account} />
        {state !== "ready" && !pending && !notify && (
          <button
            type="button"
            className="btn txt sm"
            onClick={() => onOpenUrl(CHAT_CAPABILITIES[agent].setupUrl)}
          >
            {tf("chat.agent.account.guide", { agent: agentLabel(agent) })}
          </button>
        )}
      </div>
    </AccountCard>
  );
}
