/**
 * The context ring: a small progress ring with the percent beside it. With `api` and `onOpenPage`
 * the ring opens a popover with the latest usage. Without a link to Context it stays an image.
 * Only agents with a category breakdown fetch a report on opening.
 * The fetch is aborted on close, unmount or a session change, one AbortController per request
 * (ArtifactInspector's own pattern). Escape/outside-click/Tab closing mirrors AppMenu.tsx,
 * trimmed to this panel's single always-present action instead of a row list.
 */

import { Fragment, useEffect, useRef, useState } from "react";
import {
  type ContextApi,
  ContextApiError,
  type ContextReport,
} from "../../clients/conversations/contextApi";
import { agentLabel, CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";
import { Loading } from "../Loading/Loading";
import {
  AUTO_COMPACT_NOT_REPORTED_TEXT,
  AUTO_COMPACT_OFF_TEXT,
  failedReportText,
  readAutoCompact,
} from "./autoCompactRead";
import { ContextBar, contextTone } from "./ContextBar";
import "./ContextMeter.css";

export interface ContextMeterProps {
  /** 0-100, already computed by the caller. */
  percent: number;
  sessionId: string;
  provider?: ChatAgent;
  api?: ContextApi;
  onOpenPage?: () => void;
}

const POPOVER_WIDTH = 328;
const POPOVER_EDGE = 8;

type Status =
  | { kind: "loading" }
  | { kind: "loaded"; report: ContextReport }
  | { kind: "error"; message: string };

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local zero-padded HH:MM, or a dash placeholder when there is no timestamp to read. */
function timeOf(observedAt: string | null): string {
  if (observedAt === null) return "--:--";
  const at = new Date(observedAt);
  if (Number.isNaN(at.getTime())) return "--:--";
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

const fmt = (n: number): string => n.toLocaleString("en-US");

function errorMessage(error: unknown): string {
  const status = error instanceof ContextApiError ? error.status : null;
  if (status === 409) return "Claude Code is not running for this chat.";
  if (status === 404) return "This chat is not open.";
  return "Could not read the context.";
}

function usedSegments(report: ContextReport): { label: string; tokens: number }[] {
  return (report.categories ?? [])
    .filter((category) => category.kind === "used")
    .map((category) => ({ label: category.name, tokens: category.tokens }));
}

function reservedTokens(report: ContextReport): number {
  return (report.categories ?? [])
    .filter((category) => category.kind === "buffer")
    .reduce((sum, category) => sum + category.tokens, 0);
}

/** The top three used categories, largest first. */
function topUsedCategories(report: ContextReport) {
  const used = (report.categories ?? []).filter((category) => category.kind === "used");
  return [...used].sort((a, b) => b.tokens - a.tokens).slice(0, 3);
}

/** The bar's mark: the same read as the line below, so the two never disagree — shown only once
 * `readAutoCompact` calls the report "on". */
function autoCompactMark(report: ContextReport): number | null {
  const state = readAutoCompact(report.auto_compact);
  return state.status === "on" ? state.threshold : null;
}

function autoCompactLine(report: ContextReport): string {
  const state = readAutoCompact(report.auto_compact);
  if (state.status === "on") return `Auto-compact at ${fmt(state.threshold)} tokens`;
  if (state.status === "off") return AUTO_COMPACT_OFF_TEXT;
  return AUTO_COMPACT_NOT_REPORTED_TEXT;
}

export function ContextMeter({
  percent,
  sessionId,
  provider = "claude",
  api: contextApi,
  onOpenPage,
}: ContextMeterProps) {
  const api = CHAT_CAPABILITIES[provider].detailedContext ? contextApi : undefined;
  const agent = agentLabel(provider);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ right: number; bottom: number } | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  // Fetch exactly once per opening; close, unmount or a session change all run this cleanup,
  // which is the only place the request is aborted.
  useEffect(() => {
    if (!open || !api) return;
    setStatus({ kind: "loading" });
    const controller = new AbortController();
    (async () => {
      try {
        const report = await api.get(sessionId, controller.signal);
        if (!controller.signal.aborted) setStatus({ kind: "loaded", report });
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatus({ kind: "error", message: errorMessage(error) });
        }
      }
    })();
    return () => controller.abort();
  }, [open, sessionId, api]);

  // The popover is fixed to the window, so its offsets come from the ring's own box. One
  // function serves the opening click and every window resize while it is open.
  function placePopover(): void {
    if (!wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const maxRight = Math.max(POPOVER_EDGE, window.innerWidth - POPOVER_WIDTH);
    setAnchor({
      right: Math.min(maxRight, Math.max(POPOVER_EDGE, window.innerWidth - rect.right)),
      bottom: window.innerHeight - rect.top + POPOVER_EDGE,
    });
  }

  // Escape, outside pointerdown, Tab-out and window resize, same shape as AppMenu.tsx's own
  // effect: attach while open, move focus onto the panel's one constant control, detach on close.
  // The outside press is a capture-phase pointerdown because a pane or rail resize handle calls
  // preventDefault() on pointerdown, which suppresses the mousedown a bubble listener would wait
  // for. Resize re-anchors the popover to its ring (a zoom or window resize moves the ring).
  // placePopover reads only refs, window and a state setter, so the copy from the opening stays
  // correct and the effect need not re-attach on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placePopover is stable in effect
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        setOpen(false);
        toggleRef.current?.focus();
        return;
      }
      if (!wrapRef.current?.contains(event.target as Node)) return;
      if (event.key === "Tab") setOpen(false);
    }
    function onOutside(event: PointerEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    }
    // Capture phase: App's own window keydown listener (bubble phase, added once at mount) must
    // never see an Escape this popover already handled — capturing runs window-down-to-target
    // before bubbling runs target-up-to-window, so this fires first regardless of which of the
    // two listeners was added to window first.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("resize", placePopover);
    actionRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("resize", placePopover);
    };
  }, [open]);

  const loaded = api && status.kind === "loaded" ? status.report : null;
  const totalOfMax = loaded
    ? `${loaded.total_tokens === null ? "—" : fmt(loaded.total_tokens)} of ${loaded.max_tokens === null ? "—" : fmt(loaded.max_tokens)} tokens`
    : "";
  const topCategories = loaded ? topUsedCategories(loaded) : [];
  const label = `Context window: ${percent}% used`;
  const clamped = Math.min(100, Math.max(0, percent));
  const ring = (
    <>
      <svg
        className="context-ring-svg"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <circle className="context-ring-track" cx="8" cy="8" r="6.5" />
        <circle
          className="context-ring-fill"
          cx="8"
          cy="8"
          r="6.5"
          pathLength={100}
          strokeDasharray={`${clamped} 100`}
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span className="context-ring-value" aria-hidden="true">
        {percent}%
      </span>
    </>
  );

  const source = CHAT_CAPABILITIES[provider].detailedContext
    ? `Reported by ${agent} after the last reply.`
    : `Last reported by ${agent}.`;
  if (!onOpenPage) {
    return (
      <span className="context-ring" role="img" aria-label={label} title={`${label}. ${source}`}>
        {ring}
      </span>
    );
  }

  function toggle(): void {
    if (!open) placePopover();
    setOpen((shown) => !shown);
  }

  return (
    <span className="context-ring-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={toggleRef}
        className="context-ring"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${label}. ${source} ${api ? "Show the breakdown." : "Show context usage."}`}
        onClick={toggle}
      >
        {ring}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Context"
          className="context-popover menu-panel"
          style={anchor ?? undefined}
        >
          {!api && (
            <p>{`${agent} reports ${percent}% of the context window used. A category breakdown is unavailable.`}</p>
          )}
          {api && status.kind === "loading" ? (
            <Loading announce={false}>Reading the context…</Loading>
          ) : null}
          {api && status.kind === "error" ? <p>{status.message}</p> : null}
          {loaded ? (
            loaded.observed_at === null ? (
              <p>{failedReportText(loaded)}</p>
            ) : (
              <>
                <ContextBar
                  label={totalOfMax}
                  max={loaded.max_tokens ?? 0}
                  used={usedSegments(loaded)}
                  reserved={reservedTokens(loaded)}
                  mark={autoCompactMark(loaded)}
                />
                <p>{totalOfMax}</p>
                <p>{autoCompactLine(loaded)}</p>
                {topCategories.length > 0 ? (
                  <p className="context-popover-categories context-category-colors">
                    {topCategories.map((category, index) => (
                      <Fragment key={category.name}>
                        {index > 0 ? " · " : null}
                        <span
                          className="context-popover-swatch"
                          aria-hidden="true"
                          style={{ background: `var(${contextTone(category.name)})` }}
                        />
                        {`${category.name} ${fmt(category.tokens)}`}
                      </Fragment>
                    ))}
                  </p>
                ) : null}
                <p className="context-popover-meta">{`Reported by ${agent} at ${timeOf(loaded.observed_at)}`}</p>
              </>
            )
          ) : null}
          <button
            type="button"
            ref={actionRef}
            className="btn alt sm"
            onClick={() => {
              onOpenPage();
              setOpen(false);
            }}
          >
            Open Context & loadout
          </button>
        </div>
      ) : null}
    </span>
  );
}
