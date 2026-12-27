/**
 * RequestActions: inline Allow once / Deny controls for one open permission request, meant to
 * sit directly in a run row (AgentRuns.tsx) rather than opening the full Cards.tsx treatment.
 * `onDecide` is the caller's own send; this component only tracks what became of that one call:
 * pending while it is in flight, then sent, or — when it rejects — a line with the error's
 * `ownerText` and buttons that answer again. Answering again is safe: the approvals store looks an
 * answer in doubt up before it ever sends another.
 *
 * What an answer is for is shown whole above the buttons: the tool and its summary with their
 * own line breaks and every hidden character written as its code (Cards/DecisionText.tsx), a line
 * that says so when there was one, and a line that says so when the text runs past its box.
 *
 * One click answers, so three things keep an answer with the request it was aimed at:
 * - a pointer press is ignored for a moment after the buttons appear or move (useAnswerHold.ts);
 * - buttons that have answered are marked `aria-disabled`, never `disabled`: the browser takes
 *   focus away from a disabled button and leaves the keyboard at the top of the page. The
 *   `sending` latch, not the attribute, is what stops a second answer;
 * - when the caller drops this component (its request was answered, here or elsewhere, or
 *   withdrawn) while focus is inside it, `FocusRow.tsx` gives focus to something that cannot answer:
 *   the list the request sat in when that takes focus, else the nearest control outside every
 *   request. Never another request's Allow once or Deny, where a key already on its way down
 *   would answer a request the user was not looking at.
 */
import { type ReactElement, useId, useRef, useState } from "react";
import type { PermissionRequestedData } from "../../protocol";
import { runElapsed } from "../../state/runGroups";
import { DecisionNotes, DecisionText, useOverflowing } from "../Cards/DecisionText";
import { visibleText } from "../Cards/visibleText";
import { Spinner } from "../Loading/Loading";
import { useFocusHandOff } from "./FocusRow";
import { useAnswerHold } from "./useAnswerHold";
import "./RequestActions.css";

export interface RequestActionsProps {
  request: PermissionRequestedData;
  /** The earliest moment anything made this run wait for a user decision, or null while that
   * is not yet known — runGroups.ts's own `RunRow.waitingSince`/`SessionNeed.waitingSince`. */
  waitingSince: number | null;
  nowMs: number;
  /** Settles once the answer is recorded; rejects, with `ownerText` where it knows why, if not. */
  onDecide: (allow: boolean) => Promise<void>;
}

function failureText(error: unknown): string {
  const words = (error as { ownerText?: unknown } | null)?.ownerText;
  return typeof words === "string" ? words : "Could not send your answer. Try again.";
}

export function RequestActions({
  request,
  waitingSince,
  nowMs,
  onDecide,
}: RequestActionsProps): ReactElement {
  const [phase, setPhase] = useState<"idle" | "pending" | "sent">("idle");
  const [failure, setFailure] = useState("");
  // A synchronous latch, and the only thing that stops a second answer: the buttons stay
  // clickable (see the module doc), and a second click fired before React commits the "pending"
  // render must still only send once (Cards.tsx's PermissionCard guards its own respond() the
  // same way, for the same reason).
  const sending = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const overflowing = useOverflowing(headRef);
  const hold = useAnswerHold(request.tool_use_id);
  const notesId = useId();
  useFocusHandOff(rootRef);

  // Not trimmed: a hidden character at either end is part of what would run.
  const detail = request.summary === "" ? request.tool : `${request.tool} ${request.summary}`;
  const shown = visibleText(detail);
  const latched = phase !== "idle";
  const described = shown.hidden || overflowing ? notesId : undefined;

  async function decide(allow: boolean): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setPhase("pending");
    setFailure("");
    try {
      await onDecide(allow);
      setPhase("sent");
    } catch (error) {
      sending.current = false;
      setFailure(failureText(error));
      setPhase("idle");
    }
  }

  return (
    <div className="request-actions" ref={rootRef}>
      <div className="request-actions-head" ref={headRef}>
        {"Wants to run: "}
        <DecisionText text={detail} />
      </div>
      <DecisionNotes id={notesId} hidden={shown.hidden} overflowing={overflowing} />
      {waitingSince !== null ? (
        <div className="request-actions-wait">
          {`waiting ${runElapsed(Math.max(0, nowMs - waitingSince))}`}
        </div>
      ) : null}
      <div
        className="request-actions-buttons"
        ref={hold.ref}
        data-settling={hold.settling ? "" : undefined}
        onMouseDownCapture={hold.onPointer}
        onClickCapture={hold.onPointer}
      >
        <button
          type="button"
          className="btn go sm"
          aria-disabled={latched || undefined}
          aria-label={`Allow once: ${shown.text}`}
          aria-describedby={described}
          onClick={() => void decide(true)}
        >
          Allow once
        </button>
        <button
          type="button"
          className="btn alt sm"
          aria-disabled={latched || undefined}
          aria-label={`Deny: ${shown.text}`}
          aria-describedby={described}
          onClick={() => void decide(false)}
        >
          Deny
        </button>
      </div>
      {phase === "pending" ? (
        <div className="request-actions-note" role="status">
          <Spinner className="spinner-late" />
          Sending…
        </div>
      ) : failure ? (
        <div className="request-actions-note" role="alert">
          {failure}
        </div>
      ) : null}
    </div>
  );
}
