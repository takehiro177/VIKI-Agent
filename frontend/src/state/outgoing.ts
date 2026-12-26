/** The message a chat shows as "Sending…" between Send and the server's own copy of it.
 *
 * The server announces a message only once its agent has started, which takes seconds for a
 * chat's first message, so the window shows the user's words at once. The row is never a turn: it
 * lives beside the store, and goes as soon as the chat shows anything that answers for it. */
import { useCallback, useEffect, useState } from "react";
import type { CommandReceipt, DurableApi } from "../clients/conversations/durableApi";
import type { SessionView } from "./view";

export const OUTGOING_CHECK_MS = 2000;

type Seen = Pick<SessionView, "turns" | "steers" | "error" | "closed">;

export interface Outgoing {
  text: string;
  images: number;
  /** Set once the send is accepted, so its record can be asked how it ended. */
  commandId: string | null;
  /** What the chat showed last when Send was pressed; anything newer ends the wait. */
  seen: Shown;
  /** The steers already waiting then: one of them becoming a message does not answer for this. */
  waiting: readonly string[];
  /** Send reopens a closed chat, so only a chat that closes afterwards ends the wait. */
  wasClosed: boolean;
}

interface Shown {
  user: string | null;
  steers: readonly string[];
  error: string | null;
}

function lastLiveUser(view: Seen | undefined) {
  return view?.turns.findLast((turn) => turn.user && !turn.history)?.user;
}

function shownBy(view: Seen | undefined): Shown {
  // By value: reopening or reconnecting rebuilds the same message or error as a new object.
  const user = lastLiveUser(view);
  return {
    user: user ? `${user.at}\n${user.command ?? ""}\n${user.text}` : null,
    steers: (view?.steers ?? []).map((steer) => steer.steer_id),
    error: view?.error ? `${view.error.code}\n${view.error.message}` : null,
  };
}

export function outgoingOf(text: string, images: number, view: Seen | undefined): Outgoing {
  return {
    text,
    images,
    commandId: null,
    seen: shownBy(view),
    waiting: (view?.steers ?? []).map((steer) => steer.text),
    wasClosed: view?.closed ?? false,
  };
}

/** Whether the chat still shows nothing of its own for `item`. Something that goes away, such as
 * an old error or a steer, is no answer, and neither is saved history that loads late. */
export function stillOutgoing(item: Outgoing, view: Seen | undefined): boolean {
  if (view?.closed && !item.wasClosed) return false;
  const now = shownBy(view);
  if (now.steers.some((id) => !item.seen.steers.includes(id))) return false;
  if (now.error !== null && now.error !== item.seen.error) return false;
  if (now.user === null || now.user === item.seen.user) return true;
  const text = lastLiveUser(view)?.text ?? "";
  // A steer's text is cut at a limit, so the message it becomes only starts with it.
  return text !== item.text && item.waiting.some((steer) => text.startsWith(steer));
}

export interface OutgoingMessages {
  messages: Readonly<Record<string, Outgoing>>;
  show(key: string, item: Outgoing): void;
  accepted(key: string, item: Outgoing, commandId: string): void;
  drop(key: string): void;
}

export function useOutgoing(
  sessions: Readonly<Record<string, Seen>>,
  durable: Pick<DurableApi, "getCommand">,
  onNotSent: (key: string, receipt: CommandReceipt) => void,
): OutgoingMessages {
  const [messages, setMessages] = useState<Readonly<Record<string, Outgoing>>>({});
  const drop = useCallback((key: string) => {
    setMessages((current) => {
      if (!current[key]) return current;
      const { [key]: _gone, ...rest } = current;
      return rest;
    });
  }, []);
  const show = useCallback((key: string, item: Outgoing) => {
    setMessages((current) => ({ ...current, [key]: item }));
  }, []);
  const accepted = useCallback((key: string, item: Outgoing, commandId: string) => {
    setMessages((current) =>
      current[key] === item ? { ...current, [key]: { ...item, commandId } } : current,
    );
  }, []);

  useEffect(() => {
    for (const [key, item] of Object.entries(messages))
      if (!stillOutgoing(item, sessions[key])) drop(key);
  }, [messages, sessions, drop]);

  // A send refused after its acceptance can leave no trace in the chat. Its record says so.
  useEffect(() => {
    const waiting = Object.entries(messages).filter(([, item]) => item.commandId);
    if (waiting.length === 0) return;
    let live = true;
    const timer = setInterval(() => {
      for (const [key, item] of waiting) {
        durable.getCommand(item.commandId ?? "").then(
          (receipt) => {
            if (!live || receipt.state === "accepted" || receipt.state === "dispatching") return;
            drop(key);
            if (receipt.state === "not_dispatched") onNotSent(key, receipt);
          },
          () => {
            if (live) drop(key);
          },
        );
      }
    }, OUTGOING_CHECK_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [messages, durable, drop, onNotSent]);

  return { messages, show, accepted, drop };
}
