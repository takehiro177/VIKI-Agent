/**
 * One Decision item, shown in the launcher panel: a kind chip, the `what`/`why` text, evidence
 * chips, the item's own actions (primary first), and the feedback controls that are always
 * there — "Not now", "Useful" (reads "Marked useful", pressed, once this click's own
 * `onFeedback("useful")` answers that it was saved, until the card shows a different item),
 * "Not useful" and a "⋯"
 * menu for "Stop these" and the four reasons. Every piece of server or item text (`what`, `why`,
 * an evidence label, an action's `label`) is interpolated as plain JSX, so it always lands as a
 * text node; nothing here uses `dangerouslySetInnerHTML`.
 *
 * `onAction` and `onFeedback` are already bound to this one item by the caller (the panel):
 * neither takes an item key. `ItemEvidence` carries no action `type` of its own, so a click on an
 * evidence chip that names a note (`ref`) or a chat (`session_id`) builds the matching
 * `open_note`/`open_chat` action here and hands it to `onAction`, same as any of the item's own
 * actions. An action whose `startKey` is in `pending` ignores a press, and a start then reads
 * "Starting…": its request is still on its way, and the caller keeps that set, since a card goes
 * when the panel closes. A card that leaves while it holds the focus passes it to the next card,
 * else the previous one, else the panel's "⋯".
 *
 * The "⋯" menu copies the app's existing small-menu pattern (TopBar/HelpMenu.tsx: a toggle with
 * `aria-haspopup`/`aria-expanded`, a `role="menu"` of `role="menuitem"` buttons, a window-level
 * Escape/Arrow key handler scoped to this menu's own wrapper, outside-click close) rather than
 * importing a library or extracting a shared component — the same choice RowMenu.tsx and
 * NoteActions.tsx each made for their own small menu.
 */
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  FEEDBACK_REASONS,
  type FeedbackReason,
  type FeedbackValue,
  type ItemAction,
  type ItemEvidence,
  type ItemView,
} from "../../clients/decisionLoop/types";
import { SavingButton } from "./DecisionRow";
import { itemActionLabel, KIND_LABELS, REASON_LABELS } from "./wording";
import "./ItemCard.css";

export interface ItemCardProps {
  item: ItemView;
  onAction: (action: ItemAction) => void;
  /** Answers whether the server saved it. */
  onFeedback: (value: FeedbackValue, reason?: FeedbackReason) => Promise<boolean>;
  /** The `startKey`s of the actions whose request is still on its way. */
  pending?: ReadonlySet<string> | undefined;
}

/** The action an evidence chip stands for: a note when it carries both `ref` and `workspace_id`
 * (the wire's note shape always sends them together), a chat when it carries `session_id`, or
 * none for the wire's third shape, a plain label with neither. Checking both fields together,
 * rather than `ref` alone, is also what lets TypeScript narrow `workspace_id` to a definite
 * `string` below — `exactOptionalPropertyTypes` refuses an explicit `undefined` for it. */
function evidenceAction(evidence: ItemEvidence): ItemAction | null {
  if (evidence.ref !== undefined && evidence.workspace_id !== undefined) {
    return {
      type: "open_note",
      label: evidence.label,
      primary: false,
      workspace_id: evidence.workspace_id,
      ref: evidence.ref,
    };
  }
  if (evidence.session_id !== undefined) {
    return {
      type: "open_chat",
      label: evidence.label,
      primary: false,
      session_id: evidence.session_id,
    };
  }
  return null;
}

/** An action's React key: its type and what it acts on, since an item may carry two actions of
 * one type (two chats to open). */
function actionKey(action: ItemAction): string {
  const target = [action.session_id, action.mission_id, action.routine_id, action.workspace_id];
  return [action.type, ...target, action.ref, action.call_id].map((part) => part ?? "").join(" ");
}

/** What names one item's action in `pending`. */
export function startKey(item: ItemView, action: ItemAction): string {
  return `${item.item_key} ${actionKey(action)}`;
}

/** The item's actions, stably partitioned so the primary one renders first even if the server
 * ever sends it out of order; the rest keep their given order. */
function orderedActions(actions: readonly ItemAction[]): ItemAction[] {
  return [
    ...actions.filter((action) => action.primary),
    ...actions.filter((action) => !action.primary),
  ];
}

export function ItemCard({ item, onAction, onFeedback, pending }: ItemCardProps): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // The item_key whose own Useful click already succeeded; compared against the current item so
  // a different item never shows as pressed.
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  const pressed = pressedKey === item.item_key;
  const cardRef = useRef<HTMLElement>(null);

  // A layout cleanup, so it runs while the card and its focus are still in the document.
  useLayoutEffect(() => {
    const card = cardRef.current;
    return () => {
      if (!card?.contains(document.activeElement)) return;
      const button = "button:not(:disabled)";
      const next =
        card.nextElementSibling?.querySelector<HTMLElement>(button) ??
        card.previousElementSibling?.querySelector<HTMLElement>(button) ??
        card.closest(".dloop-panel")?.querySelector<HTMLElement>(".dloop-panel-menu-toggle");
      next?.focus();
    };
  }, []);

  // Copied from TopBar/HelpMenu.tsx's own effect: Escape closes and returns focus to the toggle,
  // Up/Down cycle the menu's own items, an outside click or focus move closes it, and the first
  // item takes focus as soon as the menu opens.
  useEffect(() => {
    if (!menuOpen) return;
    function onWindowKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        setMenuOpen(false);
        toggleRef.current?.focus();
        return;
      }
      if (!wrapRef.current?.contains(event.target as Node)) return;
      if (event.key === "Tab") {
        setMenuOpen(false);
        return;
      }
      const items = itemRefs.current.filter(
        (el): el is HTMLButtonElement => el?.isConnected === true,
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[current < 0 ? 0 : (current + 1) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[
          current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
        ]?.focus();
      }
    }
    function onOutside(event: MouseEvent | FocusEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setMenuOpen(false);
    }
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("mousedown", onOutside);
    window.addEventListener("focusin", onOutside);
    itemRefs.current[0]?.focus();
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("mousedown", onOutside);
      window.removeEventListener("focusin", onOutside);
    };
  }, [menuOpen]);

  function closeMenu(): void {
    setMenuOpen(false);
    toggleRef.current?.focus();
  }

  const actions = orderedActions(item.actions);

  function markUseful(): void {
    void onFeedback("useful").then((saved) => {
      if (saved) setPressedKey(item.item_key);
    });
  }

  return (
    <article className="dloop-item" ref={cardRef}>
      <span className="chip dloop-item-kind">{KIND_LABELS[item.kind]}</span>
      <p className="dloop-item-what">{item.what}</p>
      <p className="dloop-item-why">Why now: {item.why}</p>
      {item.evidence.length > 0 ? (
        <ul className="dloop-item-evidence">
          {item.evidence.map((evidence, index) => {
            const action = evidenceAction(evidence);
            const key = `${evidence.ref ?? evidence.session_id ?? evidence.label}:${index}`;
            return (
              <li key={key}>
                {action ? (
                  <button
                    type="button"
                    className="chip dloop-item-evidence-chip"
                    onClick={() => onAction(action)}
                  >
                    {evidence.label}
                  </button>
                ) : (
                  <span className="chip dloop-item-evidence-chip">{evidence.label}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {actions.length > 0 ? (
        <div className="dloop-item-actions">
          {actions.map((action) => {
            const saving = pending?.has(startKey(item, action)) ?? false;
            const starting = saving && action.type !== "draft_chat";
            return (
              <SavingButton
                key={actionKey(action)}
                className={
                  action.primary ? "btn go sm dloop-item-action" : "btn alt sm dloop-item-action"
                }
                saving={saving}
                onClick={() => onAction(action)}
              >
                {starting ? "Starting…" : itemActionLabel(action)}
              </SavingButton>
            );
          })}
        </div>
      ) : null}
      <div className="dloop-item-feedback">
        <button
          type="button"
          className="btn txt sm dloop-item-feedback-btn"
          onClick={() => onFeedback("later")}
        >
          Not now
        </button>
        <button
          type="button"
          className="btn txt sm dloop-item-feedback-btn"
          aria-pressed={pressed}
          onClick={markUseful}
        >
          {pressed ? "Marked useful" : "Useful"}
        </button>
        <button
          type="button"
          className="btn txt sm dloop-item-feedback-btn"
          onClick={() => onFeedback("wrong")}
        >
          Not useful
        </button>
        <div className="dloop-item-menu-wrap" ref={wrapRef}>
          <button
            type="button"
            ref={toggleRef}
            className="btn txt sm dloop-item-menu-toggle"
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((shown) => !shown)}
          >
            ⋯
          </button>
          {menuOpen ? (
            <div className="dloop-item-menu menu-panel" role="menu" aria-label="More">
              <button
                type="button"
                role="menuitem"
                className="mi"
                ref={(el) => {
                  itemRefs.current[0] = el;
                }}
                onClick={() => {
                  closeMenu();
                  onFeedback("mute");
                }}
              >
                Stop these
              </button>
              {FEEDBACK_REASONS.map((reason, index) => (
                <button
                  key={reason}
                  type="button"
                  role="menuitem"
                  className="mi"
                  ref={(el) => {
                    itemRefs.current[index + 1] = el;
                  }}
                  onClick={() => {
                    closeMenu();
                    onFeedback("wrong", reason);
                  }}
                >
                  {REASON_LABELS[reason]}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}
