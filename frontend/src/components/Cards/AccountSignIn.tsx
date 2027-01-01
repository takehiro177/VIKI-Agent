import { t, tf } from "../../i18n/t";
import type { AgentAccount } from "../../state/agentAccount";
import { type AccountAgent, agentLabel } from "../../state/chatAgents";
import "./Cards.css";

/** The user has to install or update the CLI before a check can say more. */
export function needsCli({ status }: AgentAccount): boolean {
  return status?.state === "missing" || status?.state === "outdated";
}

export function AccountCheckButton({
  agent,
  account,
  className = "btn txt sm",
}: {
  agent: AccountAgent;
  account: AgentAccount;
  className?: string;
}) {
  return (
    <button type="button" className={className} disabled={account.busy} onClick={account.check}>
      {t(`chat.agent.account.check.${agent}`)}
    </button>
  );
}

export function AccountLoginButton({
  agent,
  account,
}: {
  agent: AccountAgent;
  account: AgentAccount;
}) {
  if (account.status?.login_pending) {
    return (
      <button type="button" className="btn txt sm" disabled={account.busy} onClick={account.cancel}>
        {t("chat.agent.account.cancel")}
      </button>
    );
  }
  if (account.status?.state !== "signed_out" && account.status?.state !== "ready") return null;
  return (
    <button type="button" className="btn alt sm" disabled={account.busy} onClick={account.signIn}>
      {t(
        account.status.state === "ready"
          ? "chat.agent.account.sign_in_again"
          : `chat.agent.account.sign_in.${agent}`,
      )}
    </button>
  );
}

export function AccountControls({
  agent,
  account,
}: {
  agent: AccountAgent;
  account: AgentAccount;
}) {
  return (
    <div className="settings-actions">
      <AccountLoginButton agent={agent} account={account} />
      <AccountCheckButton agent={agent} account={account} />
    </div>
  );
}

/** What to say when a file keeps the agent from running. */
export function accountFileMessage(
  agent: AccountAgent,
  { status }: AgentAccount,
): string | undefined {
  return status?.reason && status.config_path
    ? tf(`chat.agent.account.${status.reason}`, {
        agent: agentLabel(agent),
        path: status.config_path,
      })
    : undefined;
}

export function AccountMessage({ agent, account }: { agent: AccountAgent; account: AgentAccount }) {
  const file = accountFileMessage(agent, account);
  if (file)
    return (
      <span role="status" className="account-file">
        {file}
      </span>
    );
  if (account.error)
    return (
      <span role="alert">
        {tf(`chat.agent.account.error.${account.error}`, { agent: agentLabel(agent) })}
      </span>
    );
  const message = account.status?.login_pending
    ? t("chat.agent.account.browser")
    : account.busy
      ? tf("chat.agent.account.checking", { agent: agentLabel(agent) })
      : needsCli(account)
        ? tf("chat.agent.account.install", { agent: agentLabel(agent) })
        : account.status === null
          ? tf("chat.agent.account.unknown", { agent: agentLabel(agent) })
          : t(`chat.agent.account.${account.status.state}`);
  return <span role="status">{message}</span>;
}
