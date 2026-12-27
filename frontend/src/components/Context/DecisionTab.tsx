/**
 * DecisionTab: the Decision tab inside Context &
 * loadout (ContextView's `decision` slot). A picker over the last 20 calls to the Decision model
 * (`api.calls()`), then the exact state sent to whichever one is selected (`api.call(id)`) — the
 * two ContextBar bars, the version/latency/cost facts, the token split, the questions and
 * their answers (or, for a failed call, the plain failure in words), the playbook version, and
 * "What was sent" itself with a Copy button.
 *
 * `enabled` gates everything: while off, this makes no request at all, matching the
 * Decision page's own switch one level up — the
 * caller already knows that flag from the Page view, so it is a prop rather than re-read from
 * `api.calls()`'s own (redundant) `enabled` field.
 *
 * Both fetches follow ContextView.tsx's own idiom one file up: an AbortController per request,
 * aborted on unmount or on the next request, and a `signal.aborted` guard on both the resolve and
 * the reject branch so a stale answer (the user picked a different call before the first one
 * answered) is dropped rather than painted.
 *
 * `requestedCall` (the launcher's "See why," which names the call its answers came from) is
 * applied once the calls list carries it. A request the loaded list cannot answer (a newer call, or
 * the last one sent) reads the list again; a call the new list does not hold either has left it,
 * and the tab says so above the newest one. Its `request` counter, not `callId` alone, drives the
 * second effect below, so a second request for the same call still re-selects it even if the
 * user moved the picker since. The first load's own pick happens inline in the fetch below
 * (through a ref, so that effect need not depend on `requestedCall`), in the same commit that
 * reveals the picker, so it never flashes the newest call first and then corrects to the
 * requested one a render later.
 */
import { Fragment, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type {
  CallDetailView,
  CallSummary,
  CallsView,
  DecisionLoopApi,
  IdeaRunView,
  VersionSetting,
} from "../../clients/decisionLoop/types";
import { CopyButton } from "../Conversation/Copy";
import { modelFailure } from "../DecisionLoop/wording";
import { Loading } from "../Loading/Loading";
import { ContextBar } from "./ContextBar";
import "./DecisionTab.css";
import { localClock } from "./localClock";

/** Only the two routes this tab reads — the same narrowing `usePresence.ts` uses for its one
 * route, so this component cannot be handed, or accidentally call, anything else. */
export type DecisionTabApi = Pick<DecisionLoopApi, "calls" | "call">;

/** A specific call to open (the launcher's "See why"), applied by `DecisionTab` once the calls list
 * carries it. `request` changes on every ask, including a repeat naming the same `callId`, so a
 * second "See why" on the same item still re-selects it even after the user moved the picker —
 * the same `{ id, request }` idiom Conversation.tsx's own `jumpTo` prop uses. */
export interface RequestedCall {
  callId: string | null;
  request: number;
}

export interface DecisionTabProps {
  api: DecisionTabApi;
  /** The chat open in this window now, or null. A listed call whose own `session_id` matches
   * this exactly is marked "this chat"; two nulls are never a match. */
  openChatId: string | null;
  /** Mirrors the Decision page's own "Proactive VIKI" switch. */
  enabled: boolean;
  /** The launcher's "See why", naming the call its answers came from. Absent (the default)
   * the newest call is selected once the list loads. */
  requestedCall?: RequestedCall;
}

const VERSION_SETTING_WORDS: Readonly<Record<VersionSetting, string>> = {
  pinned: "pinned",
  latest: "latest stable",
  preview: "preview",
};

function formatTokens(n: number): string {
  return n.toLocaleString("en-US");
}

function sharePercent(used: number, max: number): number {
  return max > 0 ? Math.round((used / max) * 100) : 0;
}

/** "{label}: {used} of {max} tokens ({pct}%)", with an optional literal suffix — the text both
 * drawn on screen and handed to ContextBar as its one accessible name. */
function tokenBarText(label: string, used: number, max: number, suffix = ""): string {
  return `${label}: ${formatTokens(used)} of ${formatTokens(max)} tokens (${sharePercent(used, max)}%)${suffix}`;
}

/** Up to 5 decimals, trailing zeros (and a bare trailing point) trimmed off; a positive amount
 * that would round away to nothing at that precision reads "< $0.00001" rather than "$0". */
function formatCost(cost: number): string {
  if (cost > 0 && cost < 0.00001) return "< $0.00001";
  const fixed = cost.toFixed(5).replace(/0+$/, "").replace(/\.$/, "");
  return `$${fixed}`;
}

/** The picker's one option text: "14:02 · Water the seedlings · 3,912 tokens", plus " · this
 * chat" when this call ran for the chat open right now. */
function pickerOptionText(call: CallSummary, openChatId: string | null): string {
  const thisChat = openChatId !== null && call.session_id === openChatId;
  const base = `${localClock(call.at)} · ${call.title} · ${formatTokens(call.tokens)} tokens`;
  return thisChat ? `${base} · this chat` : base;
}

/** The call to select from a freshly loaded or already-loaded list: `requested`'s `callId` when
 * it names one of `calls`, else the newest (`calls[0]`, the default) — the same rule
 * whether `requested` is absent, names a call since dropped from the last 20, or never named one
 * at all (`callId: null`, the Decision page's own "See the last state sent"). */
function pickSelection(
  calls: readonly CallSummary[],
  requested: RequestedCall | undefined,
): string | null {
  if (requested !== undefined && isListed(calls, requested.callId)) return requested.callId;
  return calls[0]?.call_id ?? null;
}

function isListed(calls: readonly CallSummary[], callId: string | null): boolean {
  return calls.some((call) => call.call_id === callId);
}

/** The generic "a fetch failed" shell: ContextView.tsx's own "Could not read the context." /
 * Try again shape, reused here for both this tab's fetches. */
function FailureNotice({ text, onRetry }: { text: string; onRetry: () => void }): ReactElement {
  return (
    <>
      <p>{text}</p>
      <button type="button" onClick={onRetry}>
        Try again
      </button>
    </>
  );
}

function DetailBody({ detail }: { detail: CallDetailView }): ReactElement {
  const requestText = tokenBarText(
    "Request",
    detail.request.used,
    detail.request.max,
    " · measured",
  );
  const questionBarText = tokenBarText(
    "Largest question",
    detail.largest_question.used,
    detail.largest_question.max,
  );
  const facts =
    `Version ${detail.version}, ${VERSION_SETTING_WORDS[detail.version_setting]} · ` +
    `answered in ${formatTokens(detail.latency_ms)} ms · ${formatCost(detail.cost_usd)} · ` +
    `Long context: ${detail.long_context ? "on" : "off"}`;

  return (
    <>
      <ContextBar
        size="large"
        used={[{ label: "Request", tokens: detail.request.used }]}
        max={detail.request.max}
        label={requestText}
      />
      <p>{requestText}</p>
      <ContextBar
        size="large"
        used={[{ label: "Largest question", tokens: detail.largest_question.used }]}
        max={detail.largest_question.max}
        label={questionBarText}
      />
      <p>{questionBarText}</p>
      <p>{facts}</p>
      <p className="lbl">split estimated</p>
      <ul className="context-decision-split">
        {detail.split.map((part) => (
          <li key={part.part}>
            {part.part} · {formatTokens(part.tokens)} tokens
          </li>
        ))}
      </ul>
      {detail.outcome === "failed" ? (
        <p>{modelFailure(detail.failure)}</p>
      ) : (
        <dl className="context-decision-questions">
          {detail.questions.map((question) => (
            <Fragment key={question.name}>
              <dt>{question.label}</dt>
              <dd>{question.answer}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      <p>Question playbook {detail.playbook_version}</p>
      <h3>What was sent</h3>
      <pre className="mono context-decision-pre">{detail.state_text}</pre>
      <CopyButton getText={() => detail.state_text} label="Copy what was sent" />
      {detail.held_back > 0 ? (
        <p>{`${detail.held_back} ${detail.held_back === 1 ? "item" : "items"} held back by your never-send list`}</p>
      ) : null}
    </>
  );
}

/** Each code the idea run or its reply check can give, in plain words: why a run ended with no
 * ideas (`reason`) and why a reply or one idea was dropped (`dropped`). */
const IDEA_REASON_WORDS: Readonly<Record<string, string>> = {
  tool_used: "the run tried to use a tool or raised a card",
  stopped: "the run was stopped",
  deadline: "the run took too long",
  not_sent: "the digest could not be sent",
  cancelled: "the run was cancelled",
  error: "the run failed",
  unavailable: "the run could not start",
  internal: "VIKI Agent hit an internal error",
  too_many_sessions: "Claude Code had too many sessions open",
  cli_missing: "Claude Code was not found",
  not_logged_in: "Claude Code was not signed in",
  billing: "Claude Code reported a billing problem",
  crashed: "Claude Code stopped unexpectedly",
  reply_too_long: "the reply was too long",
  reply_not_json: "the reply was not in the expected format",
  reply_shape: "the reply did not have the expected shape",
  too_many_ideas: "the reply had too many ideas",
  idea_shape: "an idea did not have the expected shape",
  unknown_target: "an idea named an item that was not listed",
  repeated_target: "two ideas named the same item",
  bad_steps: "an idea had steps that are not allowed",
  bad_draft: "an idea had a message that is not allowed",
  bad_facts: "an idea cited facts that do not belong to its item",
  bad_note: "an idea had a note that was empty or too long",
};

/** The words for one code; an unknown one shows as another reason, never as raw text. */
export function ideaReasonText(code: string): string {
  return Object.hasOwn(IDEA_REASON_WORDS, code)
    ? (IDEA_REASON_WORDS[code] ?? "")
    : "another reason";
}

/** "Ideas kept: 2 · dropped: an idea had a note that was empty or too long (1)": what an idea
 * run produced, in words. A run with no usable reply names its reason instead. */
function ideaOutcomeText(run: IdeaRunView): string {
  if (run.reason !== "") return `No ideas: ${ideaReasonText(run.reason)}`;
  const dropped = Object.entries(run.dropped).map(
    ([reason, n]) => `${ideaReasonText(reason)} (${n})`,
  );
  const kept = `Ideas kept: ${run.kept}`;
  return dropped.length === 0 ? kept : `${kept} · dropped: ${dropped.join(", ")}`;
}

/** "Last idea run": when the scope's latest idea run started, the exact digest it was given
 * and its outcome, or an empty state before the first since the app started. */
function LastIdeaRun({ run }: { run: IdeaRunView | null | undefined }): ReactElement {
  return (
    <section className="context-decision-idea">
      <h3>Last idea run</h3>
      {run === null || run === undefined ? (
        <p>No idea run since VIKI Agent started</p>
      ) : (
        <>
          <p>{`Started at ${localClock(run.at)} · ${ideaOutcomeText(run)}`}</p>
          <pre className="mono context-decision-pre">{run.digest}</pre>
          <CopyButton getText={() => run.digest} label="Copy the idea run's digest" />
        </>
      )}
    </section>
  );
}

type CallsLoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; view: CallsView };

type DetailLoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; detail: CallDetailView };

export function DecisionTab({
  api,
  openChatId,
  enabled,
  requestedCall,
}: DecisionTabProps): ReactElement {
  const [callsState, setCallsState] = useState<CallsLoadState>({ status: "loading" });
  const [callsRetry, setCallsRetry] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailState, setDetailState] = useState<DetailLoadState | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  // Read fresh inside the fetch below (never a dependency of it: a request the loaded list can
  // answer must not force a new fetch).
  const requestedCallRef = useRef(requestedCall);
  requestedCallRef.current = requestedCall;
  /** The request the newest load started with: that list holds its call, if any list does. */
  const loadedFor = useRef(requestedCall);

  // biome-ignore lint/correctness/useExhaustiveDependencies(callsRetry): the Try again button's reload trigger, not read in the body.
  useEffect(() => {
    if (!enabled) return undefined;
    setCallsState({ status: "loading" });
    loadedFor.current = requestedCallRef.current;
    const controller = new AbortController();
    api.calls(controller.signal).then(
      (view) => {
        if (controller.signal.aborted) return;
        setCallsState({ status: "ready", view });
        // Picked in the same commit the list itself arrives in, so the picker never shows the
        // newest call for a render and only then corrects to a requested one.
        setSelectedId(pickSelection(view.calls, requestedCallRef.current));
      },
      () => {
        if (controller.signal.aborted) return;
        setCallsState({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [api, enabled, callsRetry]);

  // A fresh request (a second "See why" without leaving this tab). A load's own pick happens
  // above, inline with the list itself; a list whose load began before the request may lack its
  // call, so it is read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: must fire only when requestedCall itself changes; callsState is read fresh through the closure below, not listed as a trigger.
  useEffect(() => {
    if (requestedCall === undefined || requestedCall === loadedFor.current) return;
    if (callsState.status === "ready" && isListed(callsState.view.calls, requestedCall.callId))
      setSelectedId(requestedCall.callId);
    else setCallsRetry((value) => value + 1);
  }, [requestedCall]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(detailRetry): the Try again button's reload trigger, not read in the body.
  useEffect(() => {
    if (selectedId === null) {
      setDetailState(null);
      return undefined;
    }
    setDetailState({ status: "loading" });
    const controller = new AbortController();
    api.call(selectedId, controller.signal).then(
      (detail) => {
        if (controller.signal.aborted) return;
        setDetailState({ status: "ready", detail });
      },
      () => {
        if (controller.signal.aborted) return;
        setDetailState({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [api, selectedId, detailRetry]);

  let body: ReactNode;
  if (!enabled) {
    body = <p>Decision is off</p>;
  } else if (callsState.status === "loading") {
    body = <Loading>Loading your decisions…</Loading>;
  } else if (callsState.status === "error") {
    body = (
      <FailureNotice
        text="Could not load your decisions."
        onRetry={() => setCallsRetry((value) => value + 1)}
      />
    );
  } else if (callsState.view.calls.length === 0) {
    body = (
      <>
        <p>
          {callsState.view.latest === "rules" ? "Rules only: no model call" : "No decisions yet"}
        </p>
        <LastIdeaRun run={callsState.view.last_idea_run} />
      </>
    );
  } else {
    const { calls } = callsState.view;
    const gone =
      requestedCall !== undefined &&
      requestedCall.callId !== null &&
      !isListed(calls, requestedCall.callId);
    body = (
      <>
        {gone ? (
          <p role="status">
            The call behind that answer is no longer listed. Only the newest calls are kept here.
          </p>
        ) : null}
        <LastIdeaRun run={callsState.view.last_idea_run} />
        <label className="context-decision-field">
          <span className="lbl">Call</span>
          <select value={selectedId ?? ""} onChange={(event) => setSelectedId(event.target.value)}>
            {calls.map((call) => (
              <option key={call.call_id} value={call.call_id}>
                {pickerOptionText(call, openChatId)}
              </option>
            ))}
          </select>
        </label>
        {detailState === null || detailState.status === "loading" ? (
          <Loading>Loading this call…</Loading>
        ) : detailState.status === "error" ? (
          <FailureNotice
            text="Could not load this call."
            onRetry={() => setDetailRetry((value) => value + 1)}
          />
        ) : (
          <DetailBody detail={detailState.detail} />
        )}
      </>
    );
  }

  return (
    <div className="context-decision">
      <h2>Decision model context window</h2>
      {body}
    </div>
  );
}
