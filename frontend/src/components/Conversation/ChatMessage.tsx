/** A message to another chat in the reply that sent it, with that chat's Open where the window can
 * act on it (`HandoverContext`). */
import { type ReactElement, useContext, useSyncExternalStore } from "react";
import { useChildLeases } from "../../state/handovers";
import type { MessageBlock } from "../../state/view";
import { MessageLine } from "../Handover/MessageLine";
import { HandoverContext, type HandoverServices } from "./Handovers";

/** Brings the chat into the window without showing it: a closed one was opened by the message, and
 * its cards must reach the user. */
function Held({ childId, services }: { childId: string; services: HandoverServices }) {
  const { store, observe } = services;
  const sessions = useSyncExternalStore(store.subscribe, () => store.getSnapshot().sessions);
  useChildLeases(observe, [childId], sessions);
  return null;
}

export function ChatMessage({
  block,
  running,
  live,
}: {
  block: MessageBlock;
  running: boolean;
  /** The reply came while the window showed it, not from history. */
  live: boolean;
}): ReactElement {
  const context = useContext(HandoverContext);
  return (
    <>
      <MessageLine
        block={block}
        running={running}
        onOpen={context ? () => context.services.open(context.parentId, block.childId) : undefined}
      />
      {context && live && block.childId ? (
        <Held childId={block.childId} services={context.services} />
      ) : null}
    </>
  );
}
