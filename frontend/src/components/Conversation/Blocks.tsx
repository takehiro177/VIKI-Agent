/** Render thought, tool, notice and routing blocks within a reply. Provider and tool content stays text; thought text remains selectable, tool previews are bounded, and routing rows expose only known usage. Targeted routing rows can receive focus and expand their nested tools. */
import { type ReactElement, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  NoticeBlock,
  RoutingBlock,
  ThinkingBlock,
  ToolBlock,
  ToolRowView,
} from "../../state/view";
import { AgentFace } from "../Face/AgentFace";
import { Icon } from "../Icon/Icon";
import { ArtifactInspector } from "./ArtifactInspector";
import "./Conversation.css";
import { runIcon, runSentence, toolKind, toolWords } from "./toolKinds";

export interface ThoughtRowProps {
  block: ThinkingBlock;
  /** False once the turn has ended, so a thought the stop cut off stops pulsing. */
  running?: boolean;
}

export function ThoughtRow({ block, running = true }: ThoughtRowProps): ReactElement {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const hasText = block.text !== "";
  const blockClass = block.done || !running ? "thought-block" : "thought-block thought--running";
  const icon = (
    <span className="tool-icon">
      <Icon name="sparkle" size={14} />
    </span>
  );
  if (!block.done && !hasText) {
    return (
      <div className={blockClass}>
        <div className="thought">
          {icon}
          <span className="thought-label">Thinking</span>
        </div>
      </div>
    );
  }
  const seconds =
    !hasText && block.done && block.durationMs !== null
      ? Math.round(block.durationMs / 1000)
      : null;

  return (
    <div className={blockClass}>
      <button
        type="button"
        className="thought"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {icon}
        <span className="thought-label">Thought</span>
        {hasText ? (
          <>
            <span className="thought-sep" aria-hidden="true">
              ›
            </span>
            <span className="thought-summary">{block.text}</span>
          </>
        ) : seconds !== null ? (
          <span className="thought-duration">{` · ${seconds}s`}</span>
        ) : null}
      </button>
      {open ? (
        <div className="thought-full" id={detailsId}>
          {block.text}
        </div>
      ) : null}
    </div>
  );
}

const VISIBLE_WHEN_RUNNING = 3;

/** A row's tail; an edit's "+a −r" counts are coloured. */
function Tail({ text }: { text: string }): ReactElement {
  const diff = /^(\+\d+)(?: (−\d+))?$/.exec(text);
  return (
    <span className="tool-tail">
      {diff ? (
        <>
          <span className="tool-add">{diff[1]}</span>
          {diff[2] ? " " : null}
          {diff[2] ? <span className="tool-del">{diff[2]}</span> : null}
        </>
      ) : (
        text
      )}
    </span>
  );
}

export interface ToolBlockRowsProps {
  block: ToolBlock;
  /** The turn or agent stays active between calls. Standalone groups infer activity from rows. */
  running?: boolean;
  /** A navigation target shows every row independently of manual expansion. */
  expandAll?: boolean;
}

/** The rows-only content of one tool block, with no panel of its own; `ToolRows` below
 * wraps this in the standalone `.tools mono` panel, and Conversation.tsx uses it directly to
 * fold several adjacent tools/notice blocks into ONE shared panel instead. */
export function ToolBlockRows({
  block,
  running = block.rows.some((row) => !row.done),
  expandAll = false,
}: ToolBlockRowsProps): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const previewPrefix = useId();
  const showAll = expanded || expandAll || block.rows.length <= VISIBLE_WHEN_RUNNING;
  const recentStart = block.rows.length - (running ? VISIBLE_WHEN_RUNNING : 0);
  // Keep inspected results in arrival order, with their original index for stable preview IDs.
  const shown: { row: ToolRowView; index: number }[] = [];
  let errorCount = 0;
  block.rows.forEach((row, index) => {
    if (row.isError) errorCount++;
    if (showAll || index >= recentStart || openIds.has(row.id)) shown.push({ row, index });
  });
  const more = block.rows.length - shown.length;
  const sentence = runSentence(block.rows, running);

  // A focused row may roll out of the last three, or disappear when its
  // preview closes. The disclosure can itself appear in that same commit.
  const moreButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const trackFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === document.activeElement) returnFocus.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (returnFocus.current) moreButton.current?.focus({ preventScroll: true });
    returnFocus.current = false;
  });

  function togglePreview(id: string): void {
    setOpenIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <>
      {block.rows.length > VISIBLE_WHEN_RUNNING ? (
        <div className="tool-group-summary">
          <span className="tool-icon">
            <Icon name={runIcon(block.rows)} size={14} />
          </span>
          <span className="tool-group-sentence" title={sentence}>
            {sentence}
          </span>
          {errorCount > 0 ? (
            <span className="tool-error-count">{`${errorCount} error${errorCount === 1 ? "" : "s"}`}</span>
          ) : null}
          {more > 0 ? (
            <button
              type="button"
              ref={moreButton}
              className="tool-more"
              aria-label={`Show ${more} more tool call${more === 1 ? "" : "s"}`}
              onClick={() => setExpanded(true)}
            >
              {`+${more} more`}
            </button>
          ) : null}
        </div>
      ) : null}
      {shown.map(({ row, index }) => {
        const words = toolWords(row);
        const busy = running && !row.done && !row.isError;
        const verb = row.isError || (!row.done && !running) ? words.tried : null;
        const said = verb ?? (busy ? words.running : words.done);
        // The head is worth its space only when it says more than the verb does.
        const head =
          row.row.head !== row.tool || toolKind(row) === "other" ? row.row.head : undefined;
        const classes = [
          "tool-row",
          row.isError ? "tool-row--error" : "",
          busy ? "tool-row--running" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const open = openIds.has(row.id);
        const previewId = `${previewPrefix}-${index}`;
        const line = (
          <>
            <span className="tool-icon">
              <Icon name={words.icon} size={14} />
            </span>
            <span className="tool-verb">{said}</span>
            {head ? <span className="tool-head">{head}</span> : null}
            {row.isError ? <span className="tool-error-label">Error</span> : null}
            <span className="tool-rest">{row.row.rest}</span>
            {row.row.tail ? <Tail text={row.row.tail} /> : null}
          </>
        );
        return (
          <div key={row.id}>
            {row.done || row.command ? (
              <button
                type="button"
                ref={trackFocus}
                className={classes}
                aria-label={[said, head, row.isError ? "Error" : "", row.row.rest, row.row.tail]
                  .filter(Boolean)
                  .join(" ")}
                aria-expanded={open}
                aria-controls={open ? previewId : undefined}
                onClick={() => togglePreview(row.id)}
              >
                {line}
                <span className="tool-chevron">
                  <Icon name="chevron" size={12} />
                </span>
              </button>
            ) : (
              <div className={classes}>{line}</div>
            )}
            {open ? (
              <div className="tool-preview" id={previewId}>
                <ArtifactInspector
                  key={`${row.id}:${row.artifactResult?.source_revision ?? ""}`}
                  row={row}
                />
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

export type ToolRowsProps = ToolBlockRowsProps;

/** A tool block in its own standalone panel — RoutingRow's nested tool calls, and any tools
 * block Conversation.tsx did not need to share a panel with a neighbouring notice. */
export function ToolRows(props: ToolRowsProps): ReactElement {
  return (
    <div className="tools mono">
      <ToolBlockRows {...props} />
    </div>
  );
}

export interface RoutingRowProps {
  block: RoutingBlock;
  /** True once this row's own turn has ended while the subagent itself is still running —
   * Conversation.tsx's `renderBlock` passes `block.status === "running" && !turnRunning`. Swaps
   * the live word from "Running" to "Running in background"; unused once the subagent is done. */
  background?: boolean;
  /** True for the one row a block-level jump names (Conversation.tsx's `renderBlock` passes
   * `block.id === targetBlockId`). Outlines and briefly flashes the row (`.routing-target`),
   * lets the jump's layout effect focus the row itself via `tabIndex={-1}`, and shows its own
   * nested tool calls in full instead of collapsing them. */
  target?: boolean;
}

const STATUS_SUFFIX: Readonly<Record<RoutingBlock["status"], string>> = {
  running: "",
  completed: "",
  failed: "failed",
  stopped: "stopped",
};

function toolUseCount(n: number): string {
  return `${n} tool use${n === 1 ? "" : "s"}`;
}

function tokenCount(n: number): string {
  return n < 1000 ? `${n} tokens` : `${(n / 1000).toFixed(1)}k tokens`;
}

function elapsed(ms: number): string {
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The `.routing-meta` line's text — see this file's RoutingRow header comment for the rule. */
function routingMeta(block: RoutingBlock, background: boolean): string {
  const word =
    block.status === "completed"
      ? "Done"
      : block.status === "running"
        ? background
          ? "Running in background"
          : "Running"
        : "";
  const parts = [word];
  if (block.toolUses !== undefined) {
    parts.push(toolUseCount(block.toolUses));
    if (block.totalTokens !== undefined) parts.push(tokenCount(block.totalTokens));
    if (block.durationMs !== undefined) parts.push(elapsed(block.durationMs));
  } else if (block.tools.length > 0) {
    parts.push(toolUseCount(block.tools.length));
  }
  return [block.description, parts.filter(Boolean).join(" · ")].filter(Boolean).join(" — ");
}

export function RoutingRow({
  block,
  background = false,
  target = false,
}: RoutingRowProps): ReactElement {
  const [summaryOpen, setSummaryOpen] = useState(false);
  const summaryId = useId();
  const suffix = STATUS_SUFFIX[block.status];
  return (
    <div
      className={`routing${target ? " routing-target" : ""}`}
      data-routing-id={block.id}
      tabIndex={target ? -1 : undefined}
    >
      <div className="routing-head">
        <AgentFace name={block.agent} size={18} active={block.status === "running"} />
        <span className="routing-text mono">{`▸ routing: ${block.agent} → ${block.model}`}</span>
        {block.reason ? <span className="routing-reason jp">{`(${block.reason})`}</span> : null}
        {suffix ? <span className="routing-status">{`· ${suffix}`}</span> : null}
      </div>
      <div className="routing-meta">{routingMeta(block, background)}</div>
      {block.summary ? (
        <>
          <div
            className={`routing-summary${summaryOpen ? " routing-summary--open" : ""}`}
            id={summaryId}
            title={block.summary}
          >
            {block.summary}
          </div>
          <button
            type="button"
            className="routing-summary-toggle"
            aria-expanded={summaryOpen}
            aria-controls={summaryId}
            aria-label={`${summaryOpen ? "Collapse" : "Expand"} summary from ${block.agent}`}
            onClick={() => setSummaryOpen((open) => !open)}
          >
            {summaryOpen ? "Show less" : "Show full summary"}
          </button>
        </>
      ) : null}
      {block.tools.length > 0 ? (
        <div className="routing-tools">
          <ToolRows
            block={{ kind: "tools", id: `${block.id}-tools`, rows: block.tools }}
            running={block.status === "running"}
            expandAll={target}
          />
        </div>
      ) : null}
    </div>
  );
}

export interface NoticeLine {
  mark: string;
  head: string;
  tail: string;
}

const NOTICE_MARK: Readonly<Record<NoticeBlock["tone"], string>> = {
  denied: "⊘",
  hook: "⊘",
  compacted: "↻",
  error: "⊘",
};

/** The one place a notice is worded — see the " revises NoticeRow" rules at the top of this
 * file. `compacted` reads its tail from `subject` (the trigger); every other tone reads it from
 * `detail`. */
export function noticeLine(block: NoticeBlock): NoticeLine {
  const mark = NOTICE_MARK[block.tone];
  switch (block.tone) {
    case "denied":
      return { mark, head: `auto mode blocked ${block.subject}`, tail: block.detail };
    case "hook":
      return { mark, head: `hook ${block.subject}`, tail: block.detail };
    case "compacted":
      return { mark, head: "context compacted", tail: block.subject };
    case "error":
      return { mark, head: `error ${block.subject}`, tail: block.detail };
  }
}

export interface NoticeRowProps {
  block: NoticeBlock;
}

export function NoticeRow({ block }: NoticeRowProps): ReactElement {
  const { mark, head, tail } = noticeLine(block);
  return (
    <div className="notice-row">
      <span className="notice-mark" aria-hidden="true">
        {mark}
      </span>
      <span className="notice-text">
        {head}
        {tail ? <span className="notice-tail">{` · ${tail}`}</span> : null}
      </span>
      {block.tone === "denied" && block.judged ? (
        <span className="notice-next">
          To try again, name the action in your next message, or do it yourself. Auto mode may block
          it again.
        </span>
      ) : null}
    </div>
  );
}
