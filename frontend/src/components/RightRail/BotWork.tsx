import { useEffect, useState } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { BotUsageApi, WorkUsage } from "../../clients/messaging/botUsageApi";
import type { TeamThread } from "../../state/botThreads";
import { cutLine } from "../../state/liveNow";
import { botName } from "../Bots/team";
import { compactCount, dayLabel, formatCount, timeLabel } from "../Bots/usage/usageFormat";
import type { BotHomeWork } from "./BotHome";
import { BotHomeChip } from "./BotHomeCards";
import { useBotHomeRefresh } from "./botHomeRefresh";
import { type CardWorktree, homeProjects } from "./botHomeWork";
import { RailSection } from "./RailSection";
import "./BotWork.css";

interface Props {
  workspaceId: string;
  bot: BotRow | null;
  bots: readonly BotRow[];
  thread: TeamThread | null;
  sessionId: string | null;
  status: string;
  titleOf(id: string): string;
  worktrees: ReadonlyMap<string, CardWorktree>;
  projects: Pick<BotHomeWork, "refreshRoots" | "nudge" | "askPulls" | "pulls" | "taskCopy"> | null;
  usage: BotUsageApi | undefined;
  cue: string;
  changes: number;
  openChat(id: string): void;
  openWorktree(workspaceId: string, worktreeId: string): void;
}

const RECENT_RUNS = 16;
const noop = () => {};
const sum = (counts: readonly number[]) => counts.reduce((a, b) => a + b, 0);
function runKind(kind: string) {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}
const stamp = (at: string) => (Number.isFinite(Date.parse(at)) ? timeLabel(at) : "");

/** The Work tab mounts only for the focused Bot or team in a visible rail. The server reads the
 * log already populated at turn end. A vault change or tab close cancels an outstanding read. */
export function BotWork({
  workspaceId,
  bot,
  bots,
  thread,
  sessionId,
  status,
  titleOf,
  worktrees,
  projects,
  usage,
  cue,
  changes,
  openChat,
  openWorktree,
}: Props) {
  const [report, setReport] = useState<WorkUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a completed turn and Retry request a new log snapshot
  useEffect(() => {
    if (!usage?.work) return;
    const controller = new AbortController();
    setFailed(false);
    usage.work(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        if (data.workspace_id === workspaceId) setReport(data);
        else setFailed(true);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    const timer = window.setTimeout(() => setRefresh((n) => n + 1), 60_000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [usage, workspaceId, cue, refresh]);

  const runs = [...(bot?.card_runs ?? [])]
    .sort(
      (a, b) =>
        Number(b.session_id === sessionId) - Number(a.session_id === sessionId) ||
        Number(b.state === "live") - Number(a.state === "live") ||
        b.started_at.localeCompare(a.started_at),
    )
    .slice(0, RECENT_RUNS);
  const copies = new Map<string, CardWorktree>();
  for (const run of runs) {
    const copy = worktrees.get(run.ref);
    if (copy) copies.set(run.ref, copy);
  }
  const { ids, open } = homeProjects(copies);
  useBotHomeRefresh({
    active: !!bot && !!projects,
    projectIds: ids,
    openIds: open,
    taskCopy: projects?.taskCopy,
    cue,
    rootsKey: changes,
    pulls: projects?.pulls,
    refreshRoots: projects?.refreshRoots ?? noop,
    nudge: projects?.nudge ?? noop,
    ...(projects?.askPulls ? { askPulls: projects.askPulls } : {}),
  });

  const recorded = !failed && report?.workspace_id === workspaceId ? report : null;
  const memberChats = new Map(
    thread?.members.map((member) => [member.sessionId, member.bot?.bot_id ?? member.botId]),
  );
  const rows =
    recorded?.sessions.filter((row) =>
      thread
        ? memberChats.has(row.session_id) &&
          (!memberChats.get(row.session_id) || memberChats.get(row.session_id) === row.bot_id)
        : row.bot_id === bot?.bot_id,
    ) ?? [];
  const days =
    recorded?.dates.map((_, index) => sum(rows.map((row) => row.days[index] ?? 0))) ?? [];
  const perChat = new Map(rows.map((row) => [row.session_id, sum(row.days)]));
  const tokens = (id: string | null | undefined) => {
    const count = id ? perChat.get(id) : undefined;
    return count === undefined ? null : (
      <span className="bot-work-tokens">{formatCount(count)} tokens</span>
    );
  };
  const taskRef = runs.find((run) => run.session_id === sessionId)?.ref;
  const history = taskRef
    ? bots
        .filter((row) => row.workspace_id === workspaceId)
        .flatMap((row) =>
          (row.card_runs ?? [])
            .filter((run) => run.ref === taskRef)
            .map((run) => ({ bot: row, run })),
        )
        .sort((a, b) => a.run.started_at.localeCompare(b.run.started_at))
    : [];
  const messages = thread?.messages.slice(-16) ?? [];
  return (
    <section className="bot-work" aria-label="Bot work">
      <div className="bot-work-head">
        <strong>
          {thread
            ? `# ${thread.title.replace(/^#\s*/u, "") || "New thread"}`
            : bot
              ? botName(bot)
              : ""}
        </strong>
        <span>{status}</span>
      </div>
      {usage?.work ? (
        <RailSection title="Recorded tokens">
          {failed ? (
            <p role="status">
              Usage unavailable.{" "}
              <button type="button" className="btn txt sm" onClick={() => setRefresh((n) => n + 1)}>
                Retry
              </button>
            </p>
          ) : !recorded ? (
            <p role="status">Reading usage…</p>
          ) : !rows.length ? (
            <p>No recorded calls in this view.</p>
          ) : (
            <>
              <div className="bot-work-figures">
                <span>
                  <strong>{compactCount(days.at(-1) ?? 0)}</strong> Today
                </span>
                <span>
                  <strong>{compactCount(sum(days))}</strong> 7 days
                </span>
              </div>
              <details>
                <summary>Daily totals</summary>
                {recorded.dates.map((date, index) => (
                  <div key={date} className="bot-work-day">
                    <time dateTime={date}>{dayLabel(date)}</time>
                    <meter
                      min={0}
                      max={Math.max(1, ...days)}
                      value={days[index]}
                      aria-label={dayLabel(date)}
                    />
                    <span>{formatCount(days[index] ?? 0)}</span>
                  </div>
                ))}
                <p>Includes cache reads and writes.</p>
              </details>
            </>
          )}
          {recorded?.omitted ? <p>Partial totals from the 512 most recent chats.</p> : null}
        </RailSection>
      ) : null}
      {thread ? (
        <>
          <RailSection title="Participants">
            {thread.members
              .filter((member) => member.enabled || member.sessionId)
              .map((member) => (
                <div key={member.key} className="bot-work-member">
                  {member.sessionId ? (
                    <button
                      type="button"
                      onClick={() => member.sessionId && openChat(member.sessionId)}
                    >
                      {member.name}
                    </button>
                  ) : (
                    member.name
                  )}
                  {member.key === thread.activeMember ? <span>Working</span> : null}
                  {tokens(member.sessionId)}
                </div>
              ))}
          </RailSection>
          {messages.length ? (
            <RailSection title="Recent handoffs">
              <ol>
                {messages.map((message) => {
                  const name = thread.members.find(
                    (member) => member.key === message.memberKey,
                  )?.name;
                  return (
                    <li key={message.id}>
                      <strong>{message.memberKey ? (name ?? "Bot") : "You"}</strong>
                      <time dateTime={message.at}>{stamp(message.at)}</time>
                      {message.memberKey ? null : <p>{cutLine(message.text)}</p>}
                    </li>
                  );
                })}
              </ol>
            </RailSection>
          ) : null}
        </>
      ) : (
        <>
          {history.length > 1 ? (
            <RailSection title="Card history">
              <ol>
                {history.map(({ bot: owner, run }) => (
                  <li key={owner.bot_id}>
                    <strong>
                      {botName(owner)} · {runKind(run.kind)}
                    </strong>
                    <time dateTime={run.started_at}>{stamp(run.started_at)}</time>
                  </li>
                ))}
              </ol>
            </RailSection>
          ) : null}
          {bot && (
            <RailSection title="Recent work">
              <div className="bot-work-member">
                <button type="button" onClick={() => openChat(bot.chat_session_id)}>
                  {titleOf(bot.chat_session_id) || "Main chat"}
                </button>
                {tokens(bot.chat_session_id)}
              </div>
              {sessionId && sessionId !== bot.chat_session_id && !taskRef ? (
                <div className="bot-work-member">
                  <span>{titleOf(sessionId) || "Current chat"}</span>
                  {tokens(sessionId)}
                </div>
              ) : null}
              {runs.map((run) => {
                const copy = copies.get(run.ref);
                const id = run.session_id;
                const label = id ? titleOf(id) : "";
                return (
                  <article key={run.ref} data-current={id === sessionId}>
                    <div className="bot-work-member">
                      <strong>
                        {runKind(run.kind)} ·{" "}
                        {run.stopped ? "Stopped" : run.state === "live" ? "Working" : "Ended"}
                      </strong>
                      {tokens(id)}
                    </div>
                    {id ? (
                      <button type="button" onClick={() => openChat(id)}>
                        {label &&
                        label !== botName(bot) &&
                        label !== run.ref &&
                        label !== "Untitled session" ? (
                          <strong>{label}</strong>
                        ) : null}
                        <span>{run.ref}</span>
                      </button>
                    ) : (
                      <span>{run.ref}</span>
                    )}
                    <time dateTime={run.started_at}>{stamp(run.started_at)}</time>
                    {copy ? <BotHomeChip worktree={copy} onOpen={openWorktree} /> : null}
                  </article>
                );
              })}
            </RailSection>
          )}
        </>
      )}
    </section>
  );
}
