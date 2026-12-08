/**
 * The Bots page: read-only. It says when a Kanban card starts by itself, which projects are switched
 * to Bots work on their own (and which Bots hold each), and the project each Bot of this vault has.
 * It writes nothing; each setting is changed where it lives, through the open buttons.
 */
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import { useBotRows } from "../Bots/useBotRows";
import { projectHolders, vaultBots } from "../Bots/workSetup";
import { openHelp, useHelpAvailable } from "../Help/helpStore";
import { Loading } from "../Loading/Loading";
import "./Settings.css";

export interface BotsPageProps {
  botsApi: Pick<BotsApi, "list"> | null;
  vaultId: string | null;
  folders: readonly WorkspaceJson[];
  autoIds: ReadonlySet<string>;
  onOpenProject(workspaceId: string): void;
  onOpenBotSettings(profileId: string): void;
  onOpenBots(): void;
}

export function BotsPage({
  botsApi,
  vaultId,
  folders,
  autoIds,
  onOpenProject,
  onOpenBotSettings,
  onOpenBots,
}: BotsPageProps) {
  const helpAvailable = useHelpAvailable();
  const rows = useBotRows(vaultId === null ? null : botsApi);
  const projects = folders.filter((folder) => autoIds.has(folder.workspace_id));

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
    const entries = vaultBots(rows.bots, vaultId);
    return (
      <>
        <div className="settings-card">
          <div className="settings-card-head">
            <h3 className="settings-card-title">{t("settings.bots.projects_title")}</h3>
          </div>
          {projects.length === 0 ? (
            <p className="settings-note">{t("settings.bots.projects_empty")}</p>
          ) : (
            <>
              {projects.map((project) => {
                const holders = projectHolders(rows.bots, vaultId, project.workspace_id);
                return (
                  <div className="settings-row" key={project.workspace_id}>
                    <div className="settings-row-label">
                      <span>{project.name}</span>
                      <p className="settings-row-desc">
                        {holders.length === 0
                          ? t("settings.bots.project_no_bot")
                          : tf("settings.bots.project_bots", {
                              bots: holders
                                .map((bot) => bot.profile?.identity.name ?? bot.bot_id)
                                .join(", "),
                            })}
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
            </>
          )}
        </div>
        <div className="settings-card">
          <div className="settings-card-head">
            <h3 className="settings-card-title">{t("settings.bots.bots_title")}</h3>
          </div>
          {entries.length === 0 ? (
            <>
              <p className="settings-note">{t("settings.bots.bots_empty")}</p>
              <button type="button" className="btn alt sm" onClick={onOpenBots}>
                {t("settings.bots.open_bots")}
              </button>
            </>
          ) : (
            <>
              {entries.map(({ bot, project }) => {
                const name = bot.profile?.identity.name ?? bot.bot_id;
                return (
                  <div className="settings-row" key={bot.bot_id}>
                    <div className="settings-row-label">
                      <span>{name}</span>
                      <p className="settings-row-desc">
                        <span>
                          {project === null
                            ? t("settings.bots.bot_none")
                            : tf("settings.bots.bot_project", { project: project.name })}
                        </span>
                        {project?.slug ? (
                          <>
                            {" · "}
                            <span>{tf("settings.bots.bot_tag", { slug: project.slug })}</span>
                          </>
                        ) : null}
                      </p>
                    </div>
                    <div className="settings-row-control">
                      <button
                        type="button"
                        className="btn alt sm"
                        onClick={() => onOpenBotSettings(bot.profile_id)}
                      >
                        {tf("settings.bots.open_bot", { bot: name })}
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <section className="settings-page" aria-labelledby="bots-page-title">
      <h2 className="settings-page-title" id="bots-page-title">
        {t("settings.tab.bots")}
      </h2>
      <p className="settings-page-intro">{t("settings.page.bots.desc")}</p>

      <div className="settings-card">
        <div className="settings-card-head">
          <h3 className="settings-card-title">{t("settings.bots.rules_title")}</h3>
        </div>
        <ol>
          <li>{t("settings.bots.rule_switch")}</li>
          <li>{t("settings.bots.rule_bot")}</li>
          <li>{t("settings.bots.rule_tag")}</li>
        </ol>
        <p className="settings-note">{t("settings.bots.rules_note")}</p>
        {helpAvailable ? (
          <button
            type="button"
            className="btn txt sm"
            style={{ marginInlineStart: -14 }}
            onClick={() => openHelp({ kind: "topic", id: "agents" })}
          >
            {t("settings.bots.guide")}
          </button>
        ) : null}
      </div>

      {body()}
    </section>
  );
}
