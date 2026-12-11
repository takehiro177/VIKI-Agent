/**
 * The Bots page. It says when a Kanban card starts by itself, which registered projects are switched
 * to Bots work on their own (with the card tag each one takes), and which Bots can't start a chat
 * and why. Each setting is changed where it lives, through the open buttons. The one write is the
 * owner's click on "Switch to {model}": it re-reads the profile and saves a new revision with only
 * `runtime.model` changed, and only when the revision and the pinned model are still the ones listed.
 */
import { useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { BotLaunch, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import { t, tf } from "../../i18n/t";
import { botName } from "../Bots/team";
import { useBotRows } from "../Bots/useBotRows";
import { openHelp, useHelpAvailable } from "../Help/helpStore";
import { Loading } from "../Loading/Loading";
import { problemText } from "../Profiles/profileCopy";
import "./Settings.css";
import { TeamTextCard } from "./TeamTextCard";

export interface BotsPageProps {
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
  /** Without it the Team text card has no Compare button. */
  onOpenProfile?(profileId: string): void;
}

export function BotsPage({
  botsApi,
  profileApi,
  vaultId,
  folders,
  autoIds,
  onOpenProject,
  vaultAuto = false,
  onOpenVault,
  onOpenProfile,
}: BotsPageProps) {
  const helpAvailable = useHelpAvailable();
  const rows = useBotRows(vaultId === null ? null : botsApi);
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
    const stuck = rows.bots.flatMap((bot) => (bot.launch ? [{ bot, launch: bot.launch }] : []));
    return (
      <>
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
        {profileApi ? (
          <TeamTextCard
            bots={rows.bots}
            profileApi={profileApi}
            {...(onOpenProfile ? { onOpenProfile } : {})}
          />
        ) : null}
        <div className="settings-card">
          <div className="settings-card-head">
            <h3 className="settings-card-title">{t("settings.bots.vault_title")}</h3>
          </div>
          <div className="settings-row">
            <div className="settings-row-label">
              <span>{t(vaultAuto ? "settings.bots.vault_on" : "settings.bots.vault_off")}</span>
            </div>
            {onOpenVault ? (
              <div className="settings-row-control">
                <button type="button" className="btn alt sm" onClick={onOpenVault}>
                  {t("settings.bots.open_vault")}
                </button>
              </div>
            ) : null}
          </div>
        </div>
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
