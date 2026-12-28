/**
 * The "Written by <Bot>" section of the right sidebar's Files tab: the files a Bot's chats wrote,
 * newest first, from `BotsApi.files`. The App draws it only for a Bot of the open vault; the note
 * click below keeps its own workspace check so a row of another vault never opens here.
 *
 * Reads only while `active`: on becoming active, on a new Bot, on a new `refreshKey` and on Retry.
 * The effect's cleanup aborts the read in flight, and an aborted read never writes state. Rows of
 * the same Bot stay on screen while a re-read runs, as ConnectorsTab does. File names, folders and
 * titles are Bot-written and render as text nodes only.
 */
import { type ReactElement, useEffect, useState } from "react";
import type { BotFiles, BotsApi, BotWrittenFile } from "../../clients/messaging/botsApi";
import { t, tf, tn } from "../../i18n/t";
import { agentLabel } from "../../state/chatAgents";
import { NOTE_PATH } from "../../state/sources";
import { Loading } from "../Loading/Loading";
import { useSourcesEnv } from "../Sources/sourcesEnv";
import { shownRows } from "./botHomeGroups";
import { writtenDays, writtenLabel, writtenTime } from "./botWrittenRows";
import "./BotWrittenFiles.css";
import { RailSection } from "./RailSection";

export interface BotWrittenFilesProps {
  active: boolean;
  botId: string;
  botName: string;
  /** The workspace the Bot belongs to: a note opens only while this is the open vault. */
  botWorkspaceId: string;
  botsApi: Required<Pick<BotsApi, "files">>;
  /** The chat in front: its rows read "this chat" instead of a button. */
  chatId: string | null;
  /** Changes when the chat in front finishes a turn; while active the section reads again. */
  refreshKey: string;
  nowMs: number;
  onOpenSession(id: string): void;
}

type Read =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; botId: string; answer: BotFiles }
  | { kind: "failed" };

function partialText(answer: BotFiles): string | null {
  const vars = { scanned: answer.scanned, total: answer.total };
  switch (answer.reason) {
    case "time_budget":
      return tn("bots.files.partial.time_budget", answer.total, vars);
    case "scan_budget":
      return tn("bots.files.partial.scan_budget", answer.total, vars);
    case "agent_chats":
      return tf("bots.files.partial.agent_chats", {
        agents: new Intl.ListFormat(["en"], { type: "conjunction" }).format(
          answer.agents.map(agentLabel),
        ),
      });
    case "chat_cap":
      return t("bots.files.partial.chat_cap");
    case "file_budget":
      return t("bots.files.partial.file_budget");
    case "row_cap":
      return t("bots.files.partial.row_cap");
    case "response_budget":
      return t("bots.files.partial.response_budget");
    case "read_failed":
      return t("bots.files.partial.read_failed");
    default:
      return null;
  }
}

function chatTitle(title: string | null): string {
  if (title === null) return t("bots.files.mainChat");
  return title === "" ? t("bots.files.newThread") : title;
}

function FileRow({
  row,
  chatId,
  canOpenNote,
  onOpenNote,
  onOpenSession,
}: {
  row: BotWrittenFile;
  chatId: string | null;
  canOpenNote: boolean;
  onOpenNote: (path: string) => void;
  onOpenSession: (id: string) => void;
}): ReactElement {
  const { name, folder } = writtenLabel(row);
  const isNote = row.place === "vault" && NOTE_PATH.test(row.path);
  return (
    <li className="bot-written-row">
      {isNote && canOpenNote ? (
        <button type="button" className="bot-written-name" onClick={() => onOpenNote(row.path)}>
          {name}
        </button>
      ) : (
        <span className="bot-written-name">{name}</span>
      )}
      {folder ? <span className="bot-written-folder">{folder}</span> : null}
      <span className="bot-written-meta">
        {row.session_id === chatId ? (
          <span className="bot-written-chat">{t("bots.files.thisChat")}</span>
        ) : (
          <button
            type="button"
            className="bot-written-chat bot-written-chat--link"
            onClick={() => onOpenSession(row.session_id)}
          >
            {chatTitle(row.title)}
          </button>
        )}
        <span className="bot-written-time">{writtenTime(row.at)}</span>
      </span>
    </li>
  );
}

export function BotWrittenFiles({
  active,
  botId,
  botName,
  botWorkspaceId,
  botsApi,
  chatId,
  refreshKey,
  nowMs,
  onOpenSession,
}: BotWrittenFilesProps): ReactElement {
  const env = useSourcesEnv();
  const [read, setRead] = useState<Read>({ kind: "idle" });
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);

  // `attempt` and `refreshKey` are only triggers: Retry bumps `attempt`, and a finished turn
  // changes `refreshKey`, to run the effect again for the same Bot.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the lines above.
  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    // Rows of this same Bot stay while the re-read is pending, so a refresh does not flash the
    // loading line; every other state shows it.
    setRead((prev) => (prev.kind === "ready" && prev.botId === botId ? prev : { kind: "loading" }));
    botsApi.files(botId, controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setRead({ kind: "ready", botId, answer });
      },
      () => {
        if (controller.signal.aborted) return;
        setRead({ kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [active, botId, botsApi, attempt, refreshKey]);

  const canOpenNote = env !== null && env.workspaceId === botWorkspaceId;
  // After a change of Bot the previous Bot's answer is still in state for one commit, until the
  // read effect resets it: it must not paint under the new Bot's name.
  const shown: Read = read.kind === "ready" && read.botId !== botId ? { kind: "loading" } : read;
  const body = ((): ReactElement | null => {
    switch (shown.kind) {
      case "idle":
        return null;
      case "loading":
        return <Loading announce={false}>{tf("bots.files.loading", { name: botName })}</Loading>;
      case "failed":
        return (
          <>
            <p className="rail-empty">{tf("bots.files.error", { name: botName })}</p>
            <button type="button" className="btn txt sm" onClick={() => setAttempt((n) => n + 1)}>
              {t("bots.files.retry")}
            </button>
          </>
        );
      case "ready": {
        const rows = shown.answer.files;
        const note = partialText(shown.answer);
        const count = expanded === botId ? rows.length : shownRows(rows.length);
        const hidden = rows.length - count;
        return (
          <>
            {rows.length === 0 ? (
              shown.answer.reason === "agent_chats" ||
              shown.answer.reason === "read_failed" ? null : (
                <p className="rail-empty">{tf("bots.files.empty", { name: botName })}</p>
              )
            ) : (
              writtenDays(rows.slice(0, count), nowMs).map((day) => (
                <div key={day.label} className="bot-written-day">
                  <span className="bot-written-day-label">{day.label}</span>
                  <ul className="bot-written-list">
                    {day.rows.map((row) => (
                      <FileRow
                        key={`${row.place}|${row.folder ?? ""}|${row.path}|${row.session_id}`}
                        row={row}
                        chatId={chatId}
                        canOpenNote={canOpenNote}
                        onOpenNote={(path) => env?.openNote(path)}
                        onOpenSession={onOpenSession}
                      />
                    ))}
                  </ul>
                </div>
              ))
            )}
            {hidden > 0 ? (
              <button type="button" className="bot-written-more" onClick={() => setExpanded(botId)}>
                {tf("bots.files.showMore", { count: hidden })}
              </button>
            ) : null}
            {note ? <p className="bot-written-partial">{note}</p> : null}
          </>
        );
      }
    }
  })();

  return (
    <RailSection title={tf("bots.files.title", { name: botName })} className="bot-written">
      {body}
    </RailSection>
  );
}
