/** Team instructions, launch problems and active project routes. */
import { useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotLaunch, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import { t, tf } from "../../i18n/t";
import { BotAgentHint, BotAgentSelect, type BotAgents } from "../Bots/BotAgent";
import { botName } from "../Bots/team";
import { useBotRows } from "../Bots/useBotRows";
import { Loading } from "../Loading/Loading";
import { problemText } from "../Profiles/profileCopy";
import "./Settings.css";
import { TeamTextCard } from "./TeamTextCard";

export interface BotsPageProps {
  agents?: BotAgents | null;
  botsApi: Pick<BotsApi, "list"> | null;
  profileApi?: Pick<ProfileApi, "get" | "revise"> | null;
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
  vaultId,
  folders,
  autoIds,
  onOpenProject,
  vaultAuto = false,
  onOpenVault,
  onManageBots,
  onOpenProfile,
}: BotsPageProps) {
  const rows = useBotRows(vaultId === null ? null : botsApi, agents?.ids?.join(","));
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
    const here = rows.bots.filter((bot) => bot.workspace_id === vaultId);
    const profiles = here.filter((bot) => bot.profile && !bot.profile.archived);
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
            {profiles.map((bot) => (
              <div className="settings-row" key={bot.bot_id}>
                <div className="settings-row-label">
                  <span>{botName(bot)}</span>
                  {bot.profile?.identity.purpose ? (
                    <p className="settings-row-desc">{bot.profile.identity.purpose}</p>
                  ) : null}
                </div>
                <div className="settings-row-control bot-agent-actions">
                  {agents && (
                    <div className="bot-agent-field">
                      <BotAgentSelect agents={agents} id={bot.bot_id} name={botName(bot)} />
                      {agents.ids?.includes(bot.bot_id) && (
                        <p className="settings-row-desc">Codex default model · Full access</p>
                      )}
                    </div>
                  )}
                  {onOpenProfile && (
                    <button
                      type="button"
                      className="btn alt sm"
                      aria-label={`Edit ${botName(bot)} profile`}
                      onClick={() => onOpenProfile(bot.profile_id)}
                    >
                      Edit profile
                    </button>
                  )}
                </div>
              </div>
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
