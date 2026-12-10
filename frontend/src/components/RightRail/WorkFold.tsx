import { type ReactElement, type ReactNode, useId, useState } from "react";
import { tf } from "../../i18n/t";
import { Icon } from "../Icon/Icon";
import { shownRows } from "./botHomeGroups";

/** A titled section of the Work tab that folds when the page passes `open` and `onToggle`. */
export function WorkFold({
  title,
  total,
  open = true,
  onToggle,
  children,
}: {
  title: string;
  total: string;
  open?: boolean | undefined;
  onToggle?: (() => void) | undefined;
  children: ReactNode;
}): ReactElement {
  const bodyId = useId();
  return (
    <section className="work-fold">
      <div className="work-fold-bar">
        <button
          type="button"
          className="work-fold-head lbl"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <span className="work-fold-caret" aria-hidden="true">
            <Icon name="chevron" size={12} />
          </span>
          <span className="work-fold-title" title={title}>
            {title}
          </span>
        </button>
        <span className="work-fold-total">{total}</span>
      </div>
      {open ? <div id={bodyId}>{children}</div> : null}
    </section>
  );
}

/** Five rows, then one "Show all" button. */
export function ShowAll({
  total,
  children,
}: {
  total: number;
  children: (count: number) => ReactNode;
}): ReactElement {
  const [all, setAll] = useState(false);
  const count = all ? total : shownRows(total);
  return (
    <>
      {children(count)}
      {count < total ? (
        <button type="button" className="work-more" onClick={() => setAll(true)}>
          {tf("work_tab.show_all", { count: total })}
        </button>
      ) : null}
    </>
  );
}
