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
  seen: readonly unknown[];
  /** Send reopens a closed chat, so only a chat that closes afterwards ends the wait. */
  wasClosed: boolean;
}

function lastSeen(view: Seen | undefined): readonly unknown[] {
  // By value: reopening or reconnecting rebuilds the same message as a new object.
  const user = view?.turns.findLast((turn) => turn.user)?.user;
  return [
    user ? `${user.at}\n${user.command ?? ""}\n${user.text}` : null,
    view?.steers?.at(-1)?.steer_id ?? null,
    view?.error ?? null,
  ];
}

export function outgoingOf(text: string, images: number, view: Seen | undefined): Outgoing {
  return { text, images, commandId: null, seen: lastSeen(view), wasClosed: view?.closed ?? false };
}

/** Whether the chat still shows nothing of its own for `item`. */
export function stillOutgoing(item: Outgoing, view: Seen | undefined): boolean {
  if (view?.closed && !item.wasClosed) return false;
  return lastSeen(view).every((value, index) => value === item.seen[index]);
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
