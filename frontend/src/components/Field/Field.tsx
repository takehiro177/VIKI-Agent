import { type ReactNode, useId } from "react";
import "./Field.css";

interface ControlProps {
  id: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

export function Field({
  label,
  hint,
  group = false,
  children,
}: {
  label: string;
  hint?: string | undefined;
  group?: boolean;
  children(control: ControlProps): ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const control: ControlProps = { id };
  if (group) control["aria-labelledby"] = `${id}-label`;
  if (hint) control["aria-describedby"] = hintId;
  return (
    <div className="field">
      {group ? (
        <span className="field-label" id={`${id}-label`}>
          {label}
        </span>
      ) : (
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
      )}
      {hint ? (
        <p className="section-hint" id={hintId}>
          {hint}
        </p>
      ) : null}
      {children(control)}
    </div>
  );
}
