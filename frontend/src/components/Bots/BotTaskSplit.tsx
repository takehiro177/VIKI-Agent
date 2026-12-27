/**
 * The chat composer's offer to send a multi-task draft as separate task threads: shown above
 * SessionMediaComposer in a Bot's main chat when its draft is one plain task list (`splitTasks`)
 * and the Bot has room for more. Nothing renders while idle with no list to offer; once a send is
 * attempted, its outcome (room is full, or how many threads started) stays up even once the
 * draft that produced it is gone, so the confirmation survives the App clearing a fully-started
 * draft. A started send runs to its end even when this unmounts meanwhile (a
 * selection or view change): nothing aborts the signal it passes to `onStart`.
 */
import { type ReactElement, useState } from "react";
import { tf, tn } from "../../i18n/t";
import { splitTasks } from "../../state/taskSplit";

export interface BotTaskSplitProps {
  text: string;
  name: string;
  max: number | null;
  room: number;
  disabled: boolean;
  onStart(
    messages: string[],
    signal: AbortSignal,
  ): Promise<{ started: string[]; failed: string | null }>;
  onOpen(sessionId: string): void;
}

type Attempt =
  | { kind: "full" }
  | { kind: "starting" }
  | { kind: "done"; count: number; started: string[]; failed: string | null };

export function BotTaskSplit({
  text,
  name,
  max,
  room,
  disabled,
  onStart,
  onOpen,
}: BotTaskSplitProps): ReactElement | null {
  const [attempt, setAttempt] = useState<Attempt | null>(null);

  const messages = splitTasks(text);
  if (attempt === null && (messages === null || max === null)) return null;
  const starting = attempt?.kind === "starting";

  async function send(): Promise<void> {
    if (!messages) return;
    if (messages.length > room) {
      setAttempt({ kind: "full" });
      return;
    }
    setAttempt({ kind: "starting" });
    const result = await onStart(messages, new AbortController().signal);
    setAttempt({
      kind: "done",
      count: messages.length,
      started: result.started,
      failed: result.failed,
    });
  }

  return (
    <div className="bot-task-split">
      {messages && max !== null ? (
        <>
          <p>{tf("bots.tasks.offer", { count: messages.length })}</p>
          <button
            type="button"
            className="btn alt sm"
            disabled={disabled || starting}
            onClick={() => void send()}
          >
            {tf("bots.tasks.send", { count: messages.length })}
          </button>
        </>
      ) : null}
      {attempt?.kind === "full" && messages && messages.length > room ? (
        <p className="composer-refusal jp" role="alert">
          {tn("bots.tasks.full", room, { name, room, max })}
        </p>
      ) : null}
      {attempt?.kind === "done" ? (
        attempt.failed === null ? (
          <div>
            <p>{tf("bots.tasks.started", { count: attempt.count })}</p>
            {attempt.started.map((sessionId, index) => (
              <button
                key={sessionId}
                type="button"
                className="btn alt sm"
                onClick={() => onOpen(sessionId)}
              >
                {tf("bots.tasks.open", { n: index + 1 })}
              </button>
            ))}
          </div>
        ) : (
          <p>
            {tf("bots.tasks.partial", { started: attempt.started.length, count: attempt.count })}{" "}
            <span className="mono">{attempt.failed}</span>
          </p>
        )
      ) : null}
    </div>
  );
}
