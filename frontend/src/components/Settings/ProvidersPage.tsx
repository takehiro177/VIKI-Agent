/** Compare Claude Code and Codex account details and checks above the Git check.
 * CLI setup offers copyable commands and a guide. The optional Magpie dashboard starts
 * its own supervised process when opened or used for inference. */
import { useState } from "react";
import type { CliUpdatesApi } from "../../clients/app/cliUpdatesApi";
import type { CheckName, CheckResult, ProviderReadiness } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import { commandFor } from "../../commands";
import type { Key } from "../../i18n/index";
import { errorText, t, tf } from "../../i18n/t";
import { type PlatformKind, platformKind } from "../../platform";
import type { AgentAccount } from "../../state/agentAccount";
import { ACCOUNT_AGENTS, CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { GitMark } from "../Brand/GitMark";
import { CopyButton } from "../Conversation/Copy";
import { AccountCard, AgentAccountCard } from "./AccountCard";
import { CliUpdatesCard } from "./CliUpdatesCard";
import { localTime } from "./localTime";
import { ModelConnectionsPanel } from "./ModelConnectionsPanel";
import { READ_ONLY_NOTICE_ID } from "./ReadOnlyNotice";
import { describedBy, ReasonHint, reasonTitle } from "./ReasonHint";
import { SettingRow } from "./SettingRow";
import "./Settings.css";

/** No `onCommand`/`onNavigate`: this page issues no command a dispatcher needs to see (its two
 * checks call `store.runCheck` directly) and opens no other view. `onOpenUrl` is the one
 * exception: the setup section's guide button opens Anthropic's
 * install docs through it, same signature as `Conversation`'s and `Cards`' own prop. */
export interface ProvidersPageProps {
  store: ShellStore;
  snapshot: ShellSnapshot;
  onOpenUrl: (url: string) => void;
  accounts?: Readonly<Partial<Record<ChatAgent, AgentAccount>>>;
  /** Without it there is no Update all card (the recovery page). */
  cliUpdatesApi?: CliUpdatesApi | undefined;
}

/** The card-head pill's tone: a readiness string of "ready" reads ready, "missing"/"unusable"
 * reads error (both the CLI's and git's own vocabulary use these two words for the broken
 * cases), anything else (a login/config quirk, not a failure) reads attention. */
function readinessTone(state: string): "ready" | "attention" | "error" {
  if (state === "ready") return "ready";
  if (state === "missing" || state === "unusable") return "error";
  return "attention";
}

interface SetupCommand {
  method: "powershell" | "winget" | "terminal" | "homebrew" | "claude";
  command: string;
}

/** Per-OS install commands: PowerShell/WinGet on Windows, a curl one-liner plus Homebrew
 * on macOS, the same curl line alone on Linux (no Homebrew cask there). */
const INSTALL: Readonly<Record<PlatformKind, readonly SetupCommand[]>> = {
  windows: [
    { method: "powershell", command: "irm https://claude.ai/install.ps1 | iex" },
    { method: "winget", command: "winget install Anthropic.ClaudeCode" },
  ],
  mac: [
    { method: "terminal", command: "curl -fsSL https://claude.ai/install.sh | bash" },
    { method: "homebrew", command: "brew install --cask claude-code" },
  ],
  linux: [{ method: "terminal", command: "curl -fsSL https://claude.ai/install.sh | bash" }],
};

/** Per-OS update commands: the CLI's own self-update first, then the package manager the
 * user may have installed it with. */
const UPDATE: Readonly<Record<PlatformKind, readonly SetupCommand[]>> = {
  windows: [
    { method: "claude", command: "claude update" },
    { method: "winget", command: "winget upgrade Anthropic.ClaudeCode" },
  ],
  mac: [
    { method: "claude", command: "claude update" },
    { method: "homebrew", command: "brew upgrade claude-code" },
  ],
  linux: [{ method: "claude", command: "claude update" }],
};

/** One copyable command: a method label, the command itself, and its own Copy button — `method`
 * is a `SetupCommand["method"]` literal, so the two template-literal keys below stay in `Key`
 * with no cast. */
function CommandRow({ command }: { command: SetupCommand }) {
  const method = t(`providers.method.${command.method}`);
  return (
    <div className="providers-command">
      <span>{method}</span>
      <code className="mono">{command.command}</code>
      <CopyButton
        className="btn txt sm"
        label={tf("providers.copy", { method })}
        getText={() => command.command}
      />
    </div>
  );
}

function GuideButton({ onOpenUrl }: { onOpenUrl: (url: string) => void }) {
  return (
    <button
      type="button"
      className="btn txt sm"
      onClick={() => onOpenUrl(CHAT_CAPABILITIES.claude.setupUrl)}
    >
      {t("providers.setup.guide")}
    </button>
  );
}

/** The CLI setup block: the "missing" text, one row per `INSTALL` command for this
 * OS, and a guide button. */
function MissingSetup({ onOpenUrl }: { onOpenUrl: (url: string) => void }) {
  return (
    <>
      <p>{t("workspaces.setup.missing")}</p>
      {INSTALL[platformKind()].map((command) => (
        <CommandRow key={command.method} command={command} />
      ))}
      <GuideButton onOpenUrl={onOpenUrl} />
    </>
  );
}

/** The version-mismatch setup block: only for `version_status === "older"` ("newer" adds
 * nothing here, just the version row's own note); one row per `UPDATE` command for this OS. */
function OlderSetup({
  provider,
  oneClick,
  onOpenUrl,
}: {
  provider: ProviderReadiness;
  oneClick: boolean;
  onOpenUrl: (url: string) => void;
}) {
  return (
    <>
      <p>
        {tf(oneClick ? "providers.setup.update" : "providers.setup.update_manual", {
          min: provider.tested[0],
        })}
      </p>
      {UPDATE[platformKind()].map((command) => (
        <CommandRow key={command.method} command={command} />
      ))}
      <p>{t("providers.setup.update_package")}</p>
      <GuideButton onOpenUrl={onOpenUrl} />
    </>
  );
}

/** Priority order mirrors `ProviderReadiness.cli`: a CLI that cannot even run makes the login
 * state moot, so only the first applicable cause is shown for that half. `null` means the CLI
 * side has nothing to say (ready, and either signed in or billing-only trouble). */
function cliSetupCase(
  provider: ProviderReadiness,
): "missing" | "unusable" | "config_dir" | "login" | null {
  if (provider.cli === "missing") return "missing";
  if (provider.cli === "unusable") return "unusable";
  if (provider.cli === "config_dir_override") return "config_dir";
  if (provider.login === "signed_out" || provider.login === "unknown") return "login";
  return null;
}

const NO_RESULTS: Record<CheckName, CheckResult | null> = { provider_cli: null, git: null };
const NO_ERRORS: Record<CheckName, ShellApiError | null> = { provider_cli: null, git: null };

export function ProvidersPage({
  store,
  snapshot,
  onOpenUrl,
  accounts,
  cliUpdatesApi,
}: ProvidersPageProps) {
  const [results, setResults] = useState<Record<CheckName, CheckResult | null>>(NO_RESULTS);
  const [errors, setErrors] = useState<Record<CheckName, ShellApiError | null>>(NO_ERRORS);

  const [savingAgent, setSavingAgent] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const settings = snapshot.settings;
  const agentKey = "chat.default_agent";
  const agentSpec = settings?.keys[agentKey];
  const provider = snapshot.capabilities?.provider.claude ?? null;
  const git = snapshot.capabilities?.git ?? null;
  // Update all changes the user's own install, never the SDK's copy.
  const oneClick = cliUpdatesApi !== undefined && provider?.source !== "bundled";

  async function run(check: CheckName): Promise<void> {
    const state = commandFor("diagnostics.check", snapshot, undefined, { check });
    if (!state.enabled) return;
    setErrors((previous) => ({ ...previous, [check]: null }));
    try {
      const result = await store.runCheck(check);
      setResults((previous) => ({ ...previous, [check]: result }));
    } catch (error) {
      setErrors((previous) => ({
        ...previous,
        [check]: error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable"),
      }));
    }
  }

  function checkCard(check: CheckName) {
    const isProvider = check === "provider_cli";
    const state = commandFor("diagnostics.check", snapshot, undefined, { check });
    const result = results[check];
    const error = errors[check];
    const checkReasonId = `check-reason-${check}`;
    const checkButton = (
      <>
        <button
          type="button"
          className="btn alt sm"
          aria-disabled={!state.enabled}
          aria-describedby={describedBy(checkReasonId, state)}
          title={reasonTitle(state)}
          onClick={() => {
            if (state.enabled) void run(check);
          }}
        >
          {t(`workspaces.check.${check}`)}
        </button>
        <ReasonHint id={checkReasonId} state={state} />
      </>
    );
    const outcome = (
      <>
        {result !== null ? (
          <dl className="settings-facts">
            <div>
              <dt>{t("workspaces.check.status")}</dt>
              <dd>{t(`workspaces.check.status.${result.status}`)}</dd>
            </div>
            <div>
              <dt>{t("workspaces.check.version")}</dt>
              <dd className="mono">{result.result.version}</dd>
            </div>
            <div>
              <dt>{t("workspaces.check.duration")}</dt>
              <dd>{result.duration_ms} ms</dd>
            </div>
            <div>
              <dt>{t("workspaces.check.checked_at")}</dt>
              <dd>
                <time dateTime={result.checked_at}>{localTime(result.checked_at)}</time>
              </dd>
            </div>
          </dl>
        ) : null}
        {error !== null ? (
          <p className="settings-error" role="alert">
            {errorText(error)}
          </p>
        ) : null}
      </>
    );
    if (isProvider) {
      const providerCase = provider !== null ? cliSetupCase(provider) : null;
      return (
        <AccountCard
          agent="claude"
          pill={
            provider !== null ? (
              <span className="settings-pill" data-tone={readinessTone(provider.cli)}>
                {t(`workspaces.provider.cli.${provider.cli}`)}
              </span>
            ) : null
          }
          check={checkButton}
          facts={
            provider !== null ? (
              <>
                <div>
                  <dt>{t("workspaces.provider.version")}</dt>
                  <dd className="mono">
                    {provider.version || "—"}
                    {provider.version_status === "older" || provider.version_status === "newer" ? (
                      <span>
                        {" · " +
                          tf(`providers.version.${provider.version_status}`, {
                            min: provider.tested[0],
                            max: provider.tested[1],
                          })}
                      </span>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt>{t("providers.source")}</dt>
                  <dd>{provider.source !== "" ? t(`providers.source.${provider.source}`) : "—"}</dd>
                </div>
                <div>
                  <dt>{t("workspaces.provider.login")}</dt>
                  <dd>{t(`workspaces.provider.login.${provider.login}`)}</dd>
                </div>
                <div>
                  <dt>{t("workspaces.provider.billing")}</dt>
                  <dd>{t(`workspaces.provider.billing.${provider.billing}`)}</dd>
                </div>
                <div>
                  <dt>{t("workspaces.provider.last_checked_at")}</dt>
                  <dd>
                    {provider.last_checked_at !== null ? (
                      <time dateTime={provider.last_checked_at}>
                        {localTime(provider.last_checked_at)}
                      </time>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                {provider.problems.length > 0 ? (
                  <div>
                    <dt>{t("workspaces.provider.problems")}</dt>
                    <dd>
                      <ul>
                        {provider.problems.map((problem) => (
                          <li key={problem}>{t(`providers.problem.${problem}` as Key)}</li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ) : null}
              </>
            ) : null
          }
        >
          {outcome}
          {provider !== null &&
          (providerCase !== null ||
            provider.billing === "blocked" ||
            provider.version_status === "older") ? (
            <section aria-labelledby="provider-setup-title">
              <h3 id="provider-setup-title">{t("cmd.provider.setup")}</h3>
              {providerCase === "missing" ? <MissingSetup onOpenUrl={onOpenUrl} /> : null}
              {providerCase === "unusable" ? <p>{t("workspaces.setup.unusable")}</p> : null}
              {providerCase === "config_dir" ? <p>{t("workspaces.setup.config_dir")}</p> : null}
              {providerCase === "login" ? <p>{t("workspaces.setup.login")}</p> : null}
              {provider.version_status === "older" ? (
                <OlderSetup provider={provider} oneClick={oneClick} onOpenUrl={onOpenUrl} />
              ) : null}
              {provider.billing === "blocked" ? <p>{t("workspaces.setup.billing")}</p> : null}
              {oneClick && providerCase === null && provider.billing !== "blocked" ? null : (
                <p>{t("workspaces.setup.terminal_note")}</p>
              )}
            </section>
          ) : null}
        </AccountCard>
      );
    }
    return (
      <section key={check} className="settings-card" aria-labelledby="check-title-git">
        <div className="settings-card-head">
          <h3 className="settings-card-title" id="check-title-git">
            <GitMark />
            Git
          </h3>
          {git !== null ? (
            <span className="settings-pill" data-tone={readinessTone(git.state)}>
              {t(`workspaces.git.${git.state}`)}
            </span>
          ) : null}
          <div className="settings-actions">{checkButton}</div>
        </div>
        {git !== null ? (
          <dl className="settings-facts">
            <div>
              <dt>{t("workspaces.provider.version")}</dt>
              <dd className="mono">{git.version || "—"}</dd>
            </div>
          </dl>
        ) : null}

        {outcome}
      </section>
    );
  }

  return (
    <section
      className="settings-page"
      aria-labelledby="providers-page-title"
      aria-busy={snapshot.checkRunning !== null}
    >
      <h2 className="settings-page-title" id="providers-page-title">
        {t("settings.tab.providers")}
      </h2>

      {settings && agentSpec && (
        <SettingRow
          settingKey={agentKey}
          spec={agentSpec}
          value={settings.effective[agentKey]}
          source={settings.sources[agentKey] ?? "default"}
          readOnlyNoticeId={settings.read_only ? READ_ONLY_NOTICE_ID : null}
          status={savingAgent ? "saving" : null}
          error={agentError}
          onChange={async (key, value) => {
            if (savingAgent) return;
            setSavingAgent(true);
            setAgentError(null);
            try {
              await store.patch({ [key]: value });
            } catch (error) {
              setAgentError(error instanceof ShellApiError ? errorText(error) : t("llm.failed"));
            } finally {
              setSavingAgent(false);
            }
          }}
        />
      )}
      <div className="provider-pair">
        {checkCard("provider_cli")}
        {ACCOUNT_AGENTS.map((agent) => {
          const account = accounts?.[agent];
          return (
            account && (
              <AgentAccountCard key={agent} agent={agent} account={account} onOpenUrl={onOpenUrl} />
            )
          );
        })}
      </div>
      {cliUpdatesApi && (
        <CliUpdatesCard api={cliUpdatesApi} store={store} provider={provider} accounts={accounts} />
      )}
      <ModelConnectionsPanel store={store} snapshot={snapshot} />
      {checkCard("git")}
    </section>
  );
}
