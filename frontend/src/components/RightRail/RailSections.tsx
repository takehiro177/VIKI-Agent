/** Right-rail group: Up next's routines. */
import type { ReactElement, ReactNode } from "react";
import "./RailSections.css";

export interface UpNextSectionProps {
  routines: ReactNode;
}

export function UpNextSection({ routines }: UpNextSectionProps): ReactElement {
  return <div className="rail-up-next">{routines}</div>;
}
