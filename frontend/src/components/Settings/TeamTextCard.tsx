/**
 * The Team text card on the Bots page. It lists each seat Bot whose profile purpose or instructions
 * differ from the seat's starter text. "Update all" saves, for each ticked Bot, a new revision with
 * the new text and any renamed starter: it reads the profile again first and skips a Bot
 * whose revision moved or whose save conflicts, then goes on. The card shows nothing when no Bot
 * differs or a read fails.
 */
import { useEffect, useRef, useState } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { ProfileApi, ProfileDefinition } from "../../clients/profiles/profileApi";
import { ProfileApiError } from "../../clients/profiles/profileApi";
import { t, tf, tn } from "../../i18n/t";
import { botName, TEAM } from "../Bots/team";

interface Row {
  bot: BotRow;
  starter: { name: string; purpose: string; instructions: string };
  read: ProfileDefinition;
}

function renameStarter({ starter, read }: Pick<Row, "starter" | "read">) {
  return starter.name === "Verifier" && read.document.identity.name === "Checker";
}

/** Whether a profile already has its starter's name, purpose and instructions. */
const hasText = (read: ProfileDefinition, starter: Row["starter"]) =>
  !renameStarter({ starter, read }) &&
  read.document.identity.purpose === starter.purpose &&
  read.document.instructions === starter.instructions;

export interface TeamTextCardProps {
  bots: readonly BotRow[];
  profileApi: Pick<ProfileApi, "get" | "revise">;
  /** Without it there is no Compare button. */
  onOpenProfile?(profileId: string): void;
  onUpdated?(): void;
}

export function TeamTextCard({ bots, profileApi, onOpenProfile, onUpdated }: TeamTextCardProps) {
  const [rows, setRows] = useState<readonly Row[] | null>(null);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<readonly string[]>([]);
  const [reload, setReload] = useState(0);
  const working = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is the explicit re-read after Update all
  useEffect(() => {
    let live = true;
    const candidates = bots.flatMap((bot) => {
      const starter = TEAM.find((seat) => seat.profileId === bot.profile_id)?.starter;
      return starter && bot.profile && !bot.profile.archived ? [{ bot, starter }] : [];
    });
    Promise.all(
      candidates.map(async ({ bot, starter }) => ({
        bot,
        starter,
        read: await profileApi.get(bot.profile_id),
      })),
    ).then(
      (reads) => {
        if (!live) return;
        setRows(reads.filter(({ starter, read }) => !read.archived && !hasText(read, starter)));
      },
      () => {
        if (live) setRows([]);
      },
    );
    return () => {
      live = false;
    };
  }, [bots, profileApi, reload]);

  async function updateAll() {
    if (working.current || !rows) return;
    working.current = true;
    const said: string[] = [];
    let saved = 0;
    try {
      for (const { bot, starter, read: shown } of rows) {
        if (unticked.has(bot.bot_id)) continue;
        const changed = tf("settings.bots.team_text_changed", { bot: botName(bot) });
        try {
          const read = await profileApi.get(bot.profile_id);
          if (read.revision !== shown.revision) {
            said.push(changed);
            continue;
          }
          await profileApi.revise(bot.profile_id, crypto.randomUUID(), read.revision, {
            ...read.document,
            identity: {
              ...read.document.identity,
              purpose: starter.purpose,
              ...(renameStarter({ starter, read }) ? { name: starter.name } : {}),
            },
            instructions: starter.instructions,
          });
          saved += 1;
        } catch (error) {
          if (
            error instanceof ProfileApiError &&
            (error.status === 0 || error.code === "intake_timeout")
          ) {
            // No answer came: the profile says whether the text was saved.
            const now = await profileApi.get(bot.profile_id).catch(() => null);
            if (now && hasText(now, starter)) saved += 1;
            else said.push(tf("settings.bots.team_text_unanswered", { bot: botName(bot) }));
            continue;
          }
          said.push(
            error instanceof ProfileApiError && error.code === "conflict"
              ? changed
              : tf("settings.bots.team_text_failed", { bot: botName(bot) }),
          );
        }
      }
      setNotes([...said, tn("settings.bots.team_text_done", saved, { count: saved })]);
      if (onUpdated) onUpdated();
      else setReload((n) => n + 1);
    } finally {
      working.current = false;
    }
  }

  if (!rows || (rows.length === 0 && notes.length === 0)) return null;
  return (
    <div className="settings-card">
      <div className="settings-card-head">
        <h3 className="settings-card-title">{t("settings.bots.team_text_title")}</h3>
      </div>
      {rows.length === 0 ? null : (
        <>
          <p className="settings-note">
            {tn("settings.bots.team_text_ready", rows.length, { count: rows.length })}
          </p>
          <p className="settings-note">{t("settings.bots.team_text_help")}</p>
          {rows.map(({ bot, starter, read }) => (
            <div className="settings-row" key={bot.bot_id}>
              <div className="settings-row-label">
                <label>
                  <input
                    type="checkbox"
                    checked={!unticked.has(bot.bot_id)}
                    onChange={(event) =>
                      setUnticked((was) => {
                        const next = new Set(was);
                        if (event.target.checked) next.delete(bot.bot_id);
                        else next.add(bot.bot_id);
                        return next;
                      })
                    }
                  />{" "}
                  {renameStarter({ starter, read })
                    ? tf("settings.bots.team_text_rename", {
                        before: read.document.identity.name,
                        after: starter.name,
                      })
                    : botName(bot)}
                </label>
              </div>
              {onOpenProfile ? (
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="btn alt sm"
                    onClick={() => onOpenProfile(bot.profile_id)}
                  >
                    {t("settings.bots.team_text_compare")}
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          <div className="settings-row">
            <div className="settings-row-control">
              <button type="button" className="btn alt sm" onClick={() => void updateAll()}>
                {t("settings.bots.team_text_update")}
              </button>
            </div>
          </div>
        </>
      )}
      {notes.map((note) => (
        <p className="settings-note" role="status" key={note}>
          {note}
        </p>
      ))}
    </div>
  );
}
