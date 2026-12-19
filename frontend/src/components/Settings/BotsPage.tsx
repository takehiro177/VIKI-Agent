/** Team instructions, launch problems and active project routes. */
import { useMemo, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotLaunch, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import type { ProfileLaunchApi } from "../../clients/profiles/profileLaunchApi";
import { t, tf } from "../../i18n/t";
import { BotAgentHint, BotAgentSelect, type BotAgents, CodexBotFields } from "../Bots/BotAgent";
import { botName } from "../Bots/team";
import { useBotRows } from "../Bots/useBotRows";
import { Loading } from "../Loading/Loading";
import { problemText } from "../Profiles/profileCopy";
import { ClaudeBotFields, useClaudeBotModels } from "./ClaudeBotFields";
import "./Settings.css";
import { TeamTextCard } from "./TeamTextCard";

export interface BotsPageProps {
  agents?: BotAgents | null;
  botsApi: Pick<BotsApi, "list"> | null;
  profileApi?: (Pick<ProfileApi, "get" | "revise"> & Partial<Pick<ProfileApi, "list">>) | null;
  launchApi?: Pick<ProfileLaunchApi, "models"> | null;
  vaultId: string | null;
  folders: readonly WorkspaceJson[];
  autoIds: ReadonlySet<string>;
  onOpenProject(workspaceId: string): void;
  /** Whether the open vault is switched to Bots work on their own. */
  vaultAuto?: boolean;
  /** Without it there is no Open Vault settings button. */
  onOpenVault?(): void;
  onManageBots?(): void;
  /** Without it the Team text card has no Compare button. */
  onOpenProfile?(profileId: string): void;
}

export function BotsPage({
  agents,
  botsApi,
  profileApi,
  launchApi,
  vaultId,
  folders,
  autoIds,
  onOpenProject,
  vaultAuto = false,
  onOpenVault,
  onManageBots,
  onOpenProfile,
}: BotsPageProps) {
  const [revision, setRevision] = useState(0);
  const rows = useBotRows(
    vaultId === null ? null : botsApi,
    `${revision}:${agents?.ids?.join(",")}`,
  );
  const here = useMemo(
    () => (rows.state === "ready" ? rows.bots.filter((bot) => bot.workspace_id === vaultId) : []),
    [rows, vaultId],
  );
  const profiles = here.filter((bot) => bot.profile && !bot.profile.archived);
  const hasClaude = profiles.some(
    (bot) => !agents || (agents.ids && !agents.ids.includes(bot.bot_id)),
  );
  // Listed beside the Bot rows, not after them, so the model menus wait for one request.
  const claude = useClaudeBotModels(vaultId === null ? null : profileApi, launchApi, revision);
  const refresh = () => setRevision((was) => was + 1);
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [switched, setSwitched] = useState<ReadonlySet<string>>(new Set());
  const switching = useRef(false);

  async function switchModel(bot: BotRow, launch: BotLaunch) {
    const closest = launch.closest;
    if (switching.current || !profileApi || !bot.profile || !closest) return;
    switching.current = true;
    const note = (text: string) => setNotes((was) => ({ ...was, [bot.bot_id]: text }));
    try {
      const read = await profileApi.get(bot.profile_id);
      if (read.revision !== bot.profile.revision || read.document.runtime.model !== launch.model) {
        note(t("settings.bots.switch_changed"));
        return;
      }
      await profileApi.revise(bot.profile_id, crypto.randomUUID(), read.revision, {
        ...read.document,
        runtime: { ...read.document.runtime, model: closest },
      });
      if (profileApi.list) refresh();
      setSwitched((was) => new Set(was).add(bot.bot_id));
      note(tf("settings.bots.switched", { model: closest }));
    } catch {
      note(t("settings.bots.switch_failed"));
    } finally {
      switching.current = false;
    }
  }

  function body() {
    if (vaultId === null) return <p className="settings-note">{t("settings.bots.no_vault")}</p>;
    if (rows.state === "unavailable")
      return <p className="settings-note">{t("settings.bots.unavailable")}</p>;
    if (rows.state === "loading") return <Loading>{t("settings.bots.loading")}</Loading>;
    if (rows.state === "error")
      return (
        <p className="settings-note" role="alert">
          {t("settings.bots.read_failed")}
        </p>
      );
    const projects = (rows.projects ?? []).flatMap((project) =>
      autoIds.has(project.workspace_id)
        ? [
            {
              ...project,
              name:
                folders.find((folder) => folder.workspace_id === project.workspace_id)?.name ??
                project.slug,
            },
          ]
        : [],
    );
    const stuck = here.flatMap((bot) =>
      bot.launch && !(agents?.ids?.includes(bot.bot_id) && bot.launch.code !== "launch_blocked")
        ? [{ bot, launch: bot.launch }]
        : [],
    );
    return (
      <>
        {(agents || onOpenProfile) && profiles.length > 0 ? (
          <div className="settings-card">
            <div className="settings-card-head">
              <h3 className="settings-card-title">
                {agents ? "Agent for new chats" : "Bot profiles"}
              </h3>
            </div>
            {agents && (
              <BotAgentHint
                agents={agents}
                codex={profiles.some((bot) => agents.ids?.includes(bot.bot_id))}
              />
            )}
            {hasClaude && profileApi?.list && (
              <p className="bot-agent-hint">
                Claude Code changes update the shared profile in every vault. A saved connection
                sends Bot chat data to its provider. Routines use native models.
                {claude.connections.status === "failed" && (
                  <> {t("profiles.model.connectionFailed")}</>
                )}
              </p>
            )}
            {profiles.map((bot) => (
              <BotSettingsRow
                key={bot.bot_id}
                bot={bot}
                agents={agents}
                onOpenProfile={onOpenProfile}
                profileApi={profileApi}
                claude={claude}
                refresh={refresh}
              />
            ))}
          </div>
        ) : null}
        {stuck.length === 0 ? null : (
          <div className="settings-card">
            <div className="settings-card-head">
              <h3 className="settings-card-title">{t("settings.bots.stuck_title")}</h3>
            </div>
            {stuck.map(({ bot, launch }) => {
              const note = notes[bot.bot_id];
              return (
                <div className="settings-row" key={bot.bot_id}>
                  <div className="settings-row-label">
                    <span>{botName(bot)}</span>
                    <p className="settings-row-desc">
                      {launch.code === "model_unlisted"
                        ? tf("settings.bots.stuck.model_unlisted", { model: launch.model ?? "" })
                        : t(`settings.bots.stuck.${launch.code}`)}
                    </p>
                    {launch.code === "launch_blocked" ? (
                      <p className="settings-row-desc">
                        {problemText(launch.field ?? launch.reason ?? "", {
                          reason: launch.reason,
                        })}
                      </p>
                    ) : null}
                    {note ? (
                      <p className="settings-row-desc" role="status">
                        {note}
                      </p>
                    ) : null}
                  </div>
                  {launch.code === "model_unlisted" &&
                  launch.closest &&
                  profileApi &&
                  !switched.has(bot.bot_id) ? (
                    <div className="settings-row-control">
                      <button
                        type="button"
                        className="btn alt sm"
                        onClick={() => void switchModel(bot, launch)}
                      >
                        {tf("settings.bots.switch", { model: launch.closest })}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {!here.length &&
          (onManageBots ? (
            <div className="settings-card">
              <p className="settings-note">Add a Bot to choose its chat agent.</p>
              <button type="button" className="btn alt sm" onClick={onManageBots}>
                Manage Bots
              </button>
            </div>
          ) : (
            <p className="settings-note">Add a Bot from the Bots menu in the sidebar.</p>
          ))}
        {profileApi ? (
          <TeamTextCard
            bots={here}
            profileApi={profileApi}
            {...(profileApi.list ? { onUpdated: refresh } : {})}
            {...(onOpenProfile ? { onOpenProfile } : {})}
          />
        ) : null}
        {!vaultAuto && onOpenVault && (
          <div className="settings-row">
            <span>Automatic vault tasks are paused.</span>
            <button type="button" className="btn alt sm" onClick={onOpenVault}>
              {t("settings.bots.open_vault")}
            </button>
          </div>
        )}
        {projects.length > 0 && (
          <div className="settings-card">
            <div className="settings-card-head">
              <h3 className="settings-card-title">{t("settings.bots.projects_title")}</h3>
            </div>
            {projects.map((project) => {
              return (
                <div className="settings-row" key={project.workspace_id}>
                  <div className="settings-row-label">
                    <span>{project.name}</span>
                    <p className="settings-row-desc">
                      {tf("settings.bots.project_tag", { slug: project.slug })}
                    </p>
                  </div>
                  <div className="settings-row-control">
                    <button
                      type="button"
                      className="btn alt sm"
                      onClick={() => onOpenProject(project.workspace_id)}
                    >
                      {tf("settings.bots.open_project", { project: project.name })}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  }

  return (
    <section className="settings-page" aria-labelledby="bots-page-title">
      <h2 className="settings-page-title" id="bots-page-title">
        {t("settings.tab.bots")}
      </h2>
      {body()}
    </section>
  );
}

function BotSettingsRow({
  bot,
  agents,
  onOpenProfile,
  profileApi,
  claude,
  refresh,
}: {
  bot: BotRow;
  agents: BotsPageProps["agents"];
  onOpenProfile: BotsPageProps["onOpenProfile"];
  profileApi: BotsPageProps["profileApi"];
  claude: ReturnType<typeof useClaudeBotModels>;
  refresh(): void;
}) {
  const [busy, setBusy] = useState(false);
  const name = botName(bot);
  const codex = agents?.ids?.includes(bot.bot_id);
  return (
    <div className="settings-row bot-agent-row">
      <div className="settings-row-label">
        <span>{name}</span>
        {bot.profile?.identity.purpose && (
          <p className="settings-row-desc">{bot.profile.identity.purpose}</p>
        )}
        {onOpenProfile && (
          <button
            type="button"
            className="btn txt sm"
            aria-label={`Edit ${name} profile`}
            disabled={busy || agents?.pending === bot.bot_id}
            onClick={() => onOpenProfile(bot.profile_id)}
          >
            Edit profile
          </button>
        )}
      </div>
      <dl className="bot-agent-fields">
        {agents && (
          <div>
            <dt>Agent</dt>
            <dd>
              <BotAgentSelect agents={agents} id={bot.bot_id} name={name} disabled={busy} />
            </dd>
          </div>
        )}
        {codex && agents ? (
          <CodexBotFields agents={agents} id={bot.bot_id} name={name} />
        ) : (!agents || agents.ids) && profileApi?.list ? (
          <ClaudeBotFields
            api={profileApi}
            choices={claude}
            profileId={bot.profile_id}
            name={name}
            disabled={!!agents && (!agents.writable || agents.pending !== null)}
            busy={busy}
            setBusy={setBusy}
            refresh={refresh}
          />
        ) : null}
      </dl>
    </div>
  );
}
