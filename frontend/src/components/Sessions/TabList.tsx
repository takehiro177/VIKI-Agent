/**
 * Every tab of a strip in one menu, for a strip too crowded to read. Tabs with a state come in the
 * left rail's groups and order (`placeLiveNow`); the rest follow in the strip's order. The last
 * item closes the tabs with nothing new: never the tab in view, a pinned one, one with a state or
 * one `closable` leaves out. A handed-over chat's row says which chat asked.
 */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { t, tf } from "../../i18n/t";
import { type LiveNowState, placeLiveNow } from "../../state/liveNow";
import { howLong } from "../../state/shortAge";
import { Icon } from "../Icon/Icon";
import { StateMark } from "../LeftRail/StateMark";
import "./TabList.css";

export interface TabListRow {
  session_id: string;
  title: string;
  lead?: ReactNode;
  state?: LiveNowState;
  /** When the tab entered its state, as an ISO time. */
  since?: string;
  /** The name of the chat that handed this one its work. */
  asker?: string;
}

// The buttons of a tab are siblings of the tab button, so nothing but App's window listener sees
// their keys. Every key but Escape goes on to it (the shortcuts); Escape stays with the control.
export function stopEscape(event: KeyboardEvent<HTMLElement>): void {
  if (event.key === "Escape") event.stopPropagation();
}

/** A Radix menu trigger's open state, guarded so Radix's own pointerdown toggle and the trailing
 * click never double-fire (the same handling as OrganizedSessionMenu). */
export function useMenuOpen() {
  const [open, setOpen] = useState(false);
  const pointerClick = useRef(false);
  return {
    open,
    setOpen,
    trigger: {
      onKeyDown: stopEscape,
      onPointerDown: (event: { stopPropagation(): void }) => {
        pointerClick.current = true;
        event.stopPropagation();
      },
      onClick: (event: { stopPropagation(): void }) => {
        event.stopPropagation();
        // Radix already toggled on pointerdown; its trailing click must not reopen it.
        if (!pointerClick.current && !open) setOpen(true);
        pointerClick.current = false;
      },
    },
  };
}

/** The rows with a state in their groups, then the rest under "Nothing new". */
function sectionsOf(rows: readonly TabListRow[], nowMs: number) {
  const stated = rows.flatMap((row) =>
    row.state
      ? [
          {
            key: row.session_id,
            kind: "chat" as const,
            state: row.state,
            title: row.title,
            ...(row.since === undefined ? {} : { since: row.since }),
          },
        ]
      : [],
  );
  const byId = new Map(rows.map((row) => [row.session_id, row]));
  const sections = placeLiveNow(stated, new Map(), nowMs).groups.map((group) => ({
    heading: t(`live_now.group.${group.group}`),
    rows: group.rows.flatMap((placed) => byId.get(placed.key) ?? []),
  }));
  const quiet = rows.filter((row) => !row.state);
  if (quiet.length > 0) sections.push({ heading: t("tabs.nothing_new"), rows: quiet });
  return sections;
}

export interface TabListProps {
  rows: readonly TabListRow[];
  shownId: string | null;
  isPinned: (sessionId: string) => boolean;
  nowMs?: number | undefined;
  /** Which of these tabs the close item may take. Asked once, as the list opens. */
  closable?: ((sessionIds: readonly string[]) => Promise<readonly string[]>) | undefined;
  onSelect: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
}

export function TabList({
  rows,
  shownId,
  isPinned,
  nowMs,
  closable,
  onSelect,
  onClose,
}: TabListProps): ReactElement {
  const { open, setOpen, trigger } = useMenuOpen();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Dropdown.Root open={open} onOpenChange={setOpen} modal={false}>
      <Dropdown.Trigger
        ref={button}
        type="button"
        className="tab-list-button"
        aria-label={tf("tabs.all_label", { count: rows.length })}
        {...trigger}
      >
        {tf("tabs.all", { count: rows.length })}
        <Icon name="chevron" size={12} />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="menu-panel tab-list"
          align="end"
          onCloseAutoFocus={(event) => {
            // Closing tabs can leave too few for this button. The tab in view then takes the focus,
            // unless something else already has it.
            if (button.current || document.activeElement !== document.body) return;
            event.preventDefault();
            document.getElementById(`session-tab-${shownId}`)?.focus({ preventScroll: true });
          }}
        >
          {/* Built only while open: `closable` is asked then, not on every render. */}
          {open ? (
            <TabListItems
              rows={rows}
              shownId={shownId}
              isPinned={isPinned}
              nowMs={nowMs ?? Date.now()}
              closable={closable}
              onSelect={onSelect}
              onClose={onClose}
            />
          ) : null}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function TabListItems({
  rows,
  shownId,
  isPinned,
  nowMs,
  closable,
  onSelect,
  onClose,
}: TabListProps & { nowMs: number }): ReactElement {
  const [mayClose, setMayClose] = useState<ReadonlySet<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, as the list opens
  useEffect(() => {
    let shown = true;
    void closable?.(rows.map((row) => row.session_id)).then((ids) => {
      if (shown) setMayClose(new Set(ids));
    });
    return () => {
      shown = false;
    };
  }, []);
  const quiet = rows.filter(
    (row) =>
      !row.state &&
      row.session_id !== shownId &&
      !isPinned(row.session_id) &&
      mayClose.has(row.session_id),
  );
  return (
    <>
      {sectionsOf(rows, nowMs).map((section) => (
        <Dropdown.Group key={section.heading}>
          <Dropdown.Label className="tab-list-heading">{section.heading}</Dropdown.Label>
          {section.rows.map((row) => {
            const current = row.session_id === shownId;
            const age = howLong(row.since, nowMs);
            return (
              <Dropdown.Item
                key={row.session_id}
                className="mi tab-list-row"
                textValue={row.title}
                data-current={current || undefined}
                aria-current={current ? "true" : undefined}
                onSelect={() => onSelect(row.session_id)}
              >
                <span className="tab-list-state">
                  {row.state ? <StateMark state={row.state} /> : null}
                </span>
                {row.lead ? <span className="tab-list-lead">{row.lead}</span> : null}
                <span className="tab-list-title">{row.title}</span>
                {row.asker ? (
                  <span className="tab-list-for">{tf("handover.for", { chat: row.asker })}</span>
                ) : null}
                {age === null ? null : <span className="tab-list-time mono">{age}</span>}
              </Dropdown.Item>
            );
          })}
        </Dropdown.Group>
      ))}
      {quiet.length > 0 ? (
        <>
          <Dropdown.Separator className="tab-list-separator" />
          <Dropdown.Item
            className="mi"
            onSelect={() => {
              for (const row of quiet) onClose(row.session_id);
            }}
          >
            {quiet.length === 1
              ? t("tabs.close_one")
              : tf("tabs.close_many", { count: quiet.length })}
          </Dropdown.Item>
        </>
      ) : null}
    </>
  );
}
