/** Home tab layout: what is happening now, then what is coming. */
import type { ReactElement, ReactNode } from "react";

export interface HomeTabProps {
  activity?: ReactNode;
  team?: ReactNode;
  agents: ReactNode;
  betweenChats?: ReactNode;
  upNext: ReactNode;
}

export function HomeTab({
  activity,
  team,
  agents,
  betweenChats,
  upNext,
}: HomeTabProps): ReactElement {
  return (
    <>
      {activity}
      {team}
      {agents}
      {betweenChats}
      {upNext}
    </>
  );
}
