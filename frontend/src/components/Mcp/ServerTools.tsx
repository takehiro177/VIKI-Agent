import type { ReactNode } from "react";
import "./ServerTools.css";

export function ServerTools({
  name,
  tools,
  omitted,
  children,
}: {
  name: string;
  tools: readonly string[] | null | undefined;
  omitted: boolean | undefined;
  children: ReactNode;
}) {
  if (!tools?.length && !omitted) return <>{children}</>;
  return (
    <details className="mcp-tool-details">
      <summary>
        {children}
        <span className="mcp-tool-count">
          {omitted
            ? "Partial tool list"
            : tools?.length === 1
              ? "1 tool"
              : `${tools?.length} tools`}
        </span>
      </summary>
      {tools?.length ? (
        <ul aria-label={`${name} tools`}>
          {tools.map((tool) => (
            <li className="mono" key={tool}>
              {tool}
            </li>
          ))}
        </ul>
      ) : null}
      {omitted && <p>Some tools were omitted from this report.</p>}
    </details>
  );
}
