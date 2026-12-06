/** Home tab layout: what is happening now, then what is coming. */
import type { ReactElement, ReactNode } from "react";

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
  if (chat)
    return (
      <>
        {activity}
        {chat}
        {agents}
        {upNext}
        {betweenChats}
      </>
    );
  return (
    <>
      {activity}
      {agents}
      {betweenChats}
      {upNext}
    </>
  );
}
