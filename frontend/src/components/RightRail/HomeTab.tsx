/** Home tab layout: what is happening now, then what is coming. */
import { Fragment, type ReactElement, type ReactNode } from "react";

export interface HomeTabProps {
  activity?: ReactNode;
  agents: ReactNode;
  betweenChats?: ReactNode;
  /** A plain chat's status card and Outline. With it, Up next comes before Between chats. */
  chat?: ReactNode;
  upNext: ReactNode;
}

export function HomeTab({
  activity,
  agents,
  betweenChats,
  chat,
  upNext,
}: HomeTabProps): ReactElement {
  // Keyed slots: `chat` comes and goes with the tab in front, and positional children would
  // shift the agents section to another index and remount it (its fold and focus with it).
  const slots: [string, ReactNode][] = chat
    ? [
        ["activity", activity],
        ["chat", chat],
        ["agents", agents],
        ["upNext", upNext],
        ["betweenChats", betweenChats],
      ]
    : [
        ["activity", activity],
        ["agents", agents],
        ["betweenChats", betweenChats],
        ["upNext", upNext],
      ];
  return (
    <>
      {slots.map(([key, node]) => (
        <Fragment key={key}>{node}</Fragment>
      ))}
    </>
  );
}
