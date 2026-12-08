/**
 * The Bots page: read-only. It says when a Kanban card starts by itself and which registered projects
 * are switched to Bots work on their own, with the card tag each one takes. It writes nothing; each
 * setting is changed where it lives, through the open buttons.
 */
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import { useBotRows } from "../Bots/useBotRows";
import { openHelp, useHelpAvailable } from "../Help/helpStore";
import { Loading } from "../Loading/Loading";
import "./Settings.css";

export interface BotsPageProps {
  botsApi: Pick<BotsApi, "list"> | null;
  vaultId: string | null;
  folders: readonly WorkspaceJson[];
  autoIds: ReadonlySet<string>;
  onOpenProject(workspaceId: string): void;
}

export function BotsPage({ botsApi, vaultId, folders, autoIds, onOpenProject }: BotsPageProps) {
  const helpAvailable = useHelpAvailable();
  const rows = useBotRows(vaultId === null ? null : botsApi);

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
