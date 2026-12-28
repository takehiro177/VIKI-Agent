/**
 * AgentRuns: the right rail's run list — every subagent run of the open chats, grouped by where
 * it stands (state/runGroups.ts computes the groups and words each row; this component only
 * renders them). A run that waits for the user comes first under Working and says so: its chat is
 * the one row under Needs you. Working and Ready for review show only while
 * they hold a row; Done folds under a `<details>` whose open state this component holds (closed
 * by default), newest first within each chat, chats in the reverse of the order this window
 * first added them — so the fold survives Peek replacing and then restoring the groups.
 *
 * Clicking a row's face and text opens Peek (RunPeek.tsx) in place of the groups; Back returns
 * and refocuses the row that opened it, opening the Done fold first when reviewing moved that
 * row straight into it (see "Reviewing" below) — otherwise the row Back focuses would sit inside
 * a closed fold. The same return-and-refocus happens on its own if the peeked run's key
 * disappears from the groups entirely (its session closed while Peek was open) — there is then
 * nothing left to show. Without a `SubagentsApi` a row's face and text sit in a plain,
 * unclickable `<div>` instead of a `<button>`: there is nothing Peek could read.
 *
 * Reviewing: Peek opened on a row already in Ready for review, or a peeked row that reaches that
 * group while Peek stays open, marks it reviewed right away — once the user has looked, listing
 * it as needing a look again would be noise. Jump marks a finished row reviewed too, the same as
 * looking at it, but only once the jump itself goes ahead — one the app refuses marks nothing;
 * a still-running row is never marked just for being jumped to.
 *
 * A run row (of any kind of agent, not only a roster one) carries no `.agent`, `.s`, `.s-on`,
 * `.q`, `.rt` or `.chip` class and no `data-agent`: the roster's own frozen contract
 * (components/LeftRail/AgentsSection.tsx) and App.test.tsx's here-now count tests both count
 * exactly those, and this list must add to neither.
 *
 * Stop and answers: a running row (needs or working, never an `ended` one) shows its own
 * `RunStop` after Jump once `runs` is given, keyed by `useRunStops` with `row.key` — the caller's
 * own `RunStops`, via the optional `stops` prop (App's own outlives this list), when given, else
 * this component's own hook, so it also works on its own. Peek gets the same
 * control after "Jump to chat", plus a `requests` section offering Allow once/Deny for its own
 * run's pending tool requests once `onDecide` is given; either prop left out keeps the matching
 * control out of both places. An `ended` row is never treated as running here or in Peek: its
 * face, Peek's own polling loop and Peek's Result section all share one check.
 *
 * Focus: a row that leaves its group with focus inside it (its run stopped, Jump reviewed it) and the
 * Ready for review heading that goes with Mark reviewed hand focus on (`FocusRow`), to a row still in
 * the group or to the list.
 *
 * Handed-over chats (`handedOver`, HandedOverRun.tsx) stand in the same groups and counts, grouped
 * by their cards' state (state/handedOver.ts `handedOverRuns`): the ones that need the user above
 * every run, the others after the runs. They have no Peek; Open reviews a finished one, as Jump
 * does.
 */
import { type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { RunsApi } from "../../clients/conversations/runsApi";
import type { SubagentsApi } from "../../clients/conversations/subagentsApi";
import type { ShellRow } from "../../state/backgroundShells";
import { type ChatAgent, viewAgent } from "../../state/chatAgents";
import { type HandedOverRun, type HandoverRecords, handedOverRuns } from "../../state/handedOver";
import { NO_RECORDS } from "../../state/handovers";
import {
  groupRuns,
  type RunRequests,
  type RunRow,
  runCounts,
  runLine,
} from "../../state/runGroups";
import { shortAge } from "../../state/shortAge";
import type { SessionView } from "../../state/view";
import { visibleLine } from "../Cards/visibleText";
import { AgentFace } from "../Face/AgentFace";
import { isRunning } from "../Handover/words";
import { Icon } from "../Icon/Icon";
import { FocusRow } from "./FocusRow";
import { HandedOverRunRow } from "./HandedOverRun";
import { RunPeek } from "./RunPeek";
import { RunStop, type RunStops, useRunStops } from "./RunStop";
import { useRunStats } from "./runStats";
import "./AgentRuns.css";

export interface AgentRunsProps {
  sessions: Readonly<Record<string, SessionView>>;
  selectedId: string | null;
  labelOf: (sessionId: string) => string;
  nowMs: number;
  reviewed: ReadonlySet<string>;
  onReviewed: (keys: readonly string[]) => void;
  onJump: (sessionId: string, blockId: string | null) => boolean;
  api?: SubagentsApi | undefined;
  runs?: RunsApi | undefined;
  /** The caller's own `useRunStops`, so a stop under way outlives this list. Omitted: this
   * component builds its own, over its own running rows. */
  stops?: RunStops | undefined;
  requests?: RunRequests | undefined;
  onDecide?(sessionId: string, toolUseId: string, allow: boolean): Promise<void>;
  /** Background shell commands (state/backgroundShells.ts): rows after the running runs in
   * Working, counted there and in the empty check, with Jump only — no Stop, no Peek. Omitted:
   * the list renders as before. */
  shells?: readonly ShellRow[] | undefined;
  /** What the open chats handed over. Omitted: none is listed. */
  handedOver?:
    | {
        /** The open chats, each once and whole. */
        chats: Readonly<Record<string, SessionView>>;
        records: HandoverRecords;
        /** A chat's name; `card` is what its card calls it, for one the list does not have. */
        titleOf(sessionId: string, card: string): string;
        onOpen(parentId: string, childId: string): void;
        onStop(parentId: string, handover: string): Promise<void>;
      }
    | undefined;
}

export function AgentRuns({
  sessions,
  selectedId,
  labelOf,
  nowMs,
  reviewed,
  onReviewed,
  onJump,
  api,
  runs,
  stops,
  requests,
  onDecide,
  shells = [],
  handedOver,
}: AgentRunsProps): ReactElement {
  const groups = useMemo(
    () => groupRuns(sessions, reviewed, requests),
    [sessions, reviewed, requests],
  );
  const chats = handedOver?.chats ?? sessions;
  const records = handedOver?.records ?? NO_RECORDS;
  const handed = useMemo(
    () => handedOverRuns(chats, records, reviewed),
    [chats, records, reviewed],
  );
  const [tick, setTick] = useState<number>(() => Date.now());
  const workingCount =
    groups.needs.length +
    groups.working.length +
    handed.needs.length +
    handed.working.length +
    shells.length;
  const active = workingCount > 0;

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);

  const now = Math.max(nowMs, tick);
  const runningRows = [...groups.needs, ...groups.working];
  const statsInputs = runningRows.map((row) => ({
    key: row.key,
    sessionId: row.sessionId,
    blockId: row.block.id,
  }));
  const stats = useRunStats(api, statsInputs, now);
  // This component's own phase machine, used only without the caller's shared one (`stops` the
  // prop) — see the module doc and AgentRunsProps' own comment.
  const ownStops = useRunStops(runs, new Set(runningRows.map((row) => row.key)));
  const runStops = stops ?? ownStops;

  const [peekKey, setPeekKey] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const runRefs = useRef(new Map<string, HTMLButtonElement>());
  const listRef = useRef<HTMLDivElement>(null);
  const focusKeyRef = useRef<string | null>(null);

  const peekedRow =
    peekKey === null
      ? undefined
      : (groups.needs.find((row) => row.key === peekKey) ??
        groups.working.find((row) => row.key === peekKey) ??
        groups.review.find((row) => row.key === peekKey) ??
        groups.done.find((row) => row.key === peekKey));

  // The peeked run left the groups entirely (its session closed): there is nothing left to show,
  // so this returns to the list on its own, the same as Back — see the module doc. Focus follows
  // only when it was in the Peek that is gone, never out of a box somebody types in.
  useEffect(() => {
    if (peekKey !== null && peekedRow === undefined) {
      const focused = document.activeElement;
      if (focused === null || focused === document.body) focusKeyRef.current = peekKey;
      setPeekKey(null);
    }
  }, [peekKey, peekedRow]);

  // Peek stands in for having looked at the run: this fires the moment the peeked row is one
  // Ready for review lists, whether that was already true when Peek opened or only becomes true
  // while it stays open.
  useEffect(() => {
    if (peekKey !== null && groups.review.some((row) => row.key === peekKey)) {
      onReviewed([peekKey]);
    }
  }, [groups, peekKey, onReviewed]);

  useEffect(() => {
    if (peekKey === null && focusKeyRef.current !== null) {
      // A row that left this list leaves focus to the list.
      (runRefs.current.get(focusKeyRef.current) ?? listRef.current)?.focus();
      focusKeyRef.current = null;
    }
  }, [peekKey]);

  function providerOf(sessionId: string): ChatAgent | undefined {
    const view = sessions[sessionId];
    return view && viewAgent(view);
  }

  function chatLabel(sessionId: string): string {
    return sessionId === selectedId ? "this chat" : labelOf(sessionId);
  }

  function handleJump(row: RunRow): void {
    const jumped = onJump(row.sessionId, row.block.id);
    if (jumped && row.block.status !== "running") onReviewed([row.key]);
  }

  function handleBack(): void {
    focusKeyRef.current = peekKey;
    // Reviewing (see the module doc) may have moved this row straight into Done while Peek was
    // open; open the fold now so the focus set above lands on a row that is actually visible.
    if (peekKey !== null && groups.done.some((row) => row.key === peekKey)) setDoneOpen(true);
    setPeekKey(null);
  }

  function renderRun(row: RunRow): ReactElement {
    const running = row.block.status === "running" && !row.ended;
    const chat = chatLabel(row.sessionId);
    const line1 = [row.block.agent, row.block.description]
      .filter((part) => part !== "")
      .join(" · ");
    const line2 = [chat, runCounts(row, stats.get(row.key), now)]
      .filter((part) => part !== "")
      .join(" · ");
    // Codes only for a waiting request: an answer's emoji may hold a joiner.
    const line = runLine(row);
    const line3 = !row.ended && row.requests.length > 0 ? visibleLine(line) : line;
    const body: ReactNode = (
      <>
        <AgentFace name={row.block.agent} size={18} active={running} />
        <span className="run-body">
          <span className="run-line">{line1}</span>
          <span className="run-line">{line2}</span>
          {line3 !== "" ? <span className="run-line">{line3}</span> : null}
        </span>
      </>
    );
    return (
      <FocusRow className="run" data-run-key={row.key} key={row.key}>
        {api ? (
          <button
            type="button"
            className="run-open"
            title={line3 !== "" ? line3 : undefined}
            onClick={() => setPeekKey(row.key)}
            ref={(el) => {
              if (el) runRefs.current.set(row.key, el);
              else runRefs.current.delete(row.key);
            }}
          >
            {body}
          </button>
        ) : (
          <div className="run-open" title={line3 !== "" ? line3 : undefined}>
            {body}
          </div>
        )}
        <button
          type="button"
          className="run-jump"
          aria-label={`Jump to ${row.block.agent} in ${chat}`}
          onClick={() => handleJump(row)}
        >
          Jump
        </button>
        {running && runs ? (
          <RunStop
            agent={row.block.agent}
            chat={chat}
            provider={providerOf(row.sessionId)}
            phase={runStops.phase(row.key)}
            nowMs={now}
            onAsk={() => runStops.ask(row.key)}
            onCancel={() => runStops.cancel(row.key)}
            onSend={() => runStops.send(row.key, row.sessionId, row.block.id)}
          />
        ) : null}
      </FocusRow>
    );
  }

  function renderHanded(run: HandedOverRun): ReactNode {
    if (!handedOver) return null;
    const { parentId, childId, handover, facts } = run;
    return (
      <HandedOverRunRow
        key={run.key}
        run={run}
        title={handedOver.titleOf(childId, run.title)}
        chat={chatLabel(parentId)}
        nowMs={now}
        onOpen={() => {
          handedOver.onOpen(parentId, childId);
          if (facts.state === null || !isRunning(facts.state)) onReviewed([run.key]);
        }}
        onStop={() => handedOver.onStop(parentId, handover)}
      />
    );
  }

  // The command and chat title are text nodes only; the command's full text is its `title`
  // because the row truncates it at the rail's narrowest width.
  function renderShell(shell: ShellRow): ReactElement {
    const chat = chatLabel(shell.sessionId);
    // The chat and the age are separate spans so a long chat title truncates and the age stays.
    const age =
      shell.startedAt === null ? null : ` · ${shortAge(Math.max(0, now - shell.startedAt))}`;
    return (
      <div className="run chat-home-shell" key={shell.key}>
        <span className="chat-home-shell-icon">
          <Icon name="terminal" size={14} />
        </span>
        <span className="run-body">
          <span className="chat-home-shell-command" title={shell.command}>
            {shell.command}
          </span>
          <span className="chat-home-shell-meta">
            <span className="chat-home-shell-chat">{chat}</span>
            {age === null ? null : <span className="chat-home-shell-age">{age}</span>}
          </span>
        </span>
        <button
          type="button"
          className="run-jump"
          aria-label={`Jump to ${shell.command} in ${chat}`}
          onClick={() => onJump(shell.sessionId, null)}
        >
          Jump
        </button>
      </div>
    );
  }

  if (peekedRow !== undefined && api) {
    const peekedRunning = peekedRow.block.status === "running" && !peekedRow.ended;
    return (
      <div className="agent-runs">
        <RunPeek
          row={peekedRow}
          chat={chatLabel(peekedRow.sessionId)}
          api={api}
          nowMs={now}
          onBack={handleBack}
          onJump={() => handleJump(peekedRow)}
          stop={
            runs && peekedRunning
              ? {
                  provider: providerOf(peekedRow.sessionId),
                  phase: runStops.phase(peekedRow.key),
                  onAsk: () => runStops.ask(peekedRow.key),
                  onCancel: () => runStops.cancel(peekedRow.key),
                  onSend: () =>
                    runStops.send(peekedRow.key, peekedRow.sessionId, peekedRow.block.id),
                }
              : undefined
          }
          requests={
            onDecide
              ? {
                  items: peekedRow.requests,
                  waitingSince: peekedRow.waitingSince,
                  onDecide: (toolUseId, allow) => onDecide(peekedRow.sessionId, toolUseId, allow),
                }
              : undefined
          }
        />
      </div>
    );
  }

  const reviewCount = groups.review.length + handed.review.length;
  const doneCount = groups.done.length + handed.done.length;
  const empty = workingCount + reviewCount + doneCount === 0;

  return (
    <div className="agent-runs" ref={listRef} tabIndex={-1}>
      {empty ? (
        <p className="runs-empty">No agent runs in open chats.</p>
      ) : (
        <>
          {workingCount > 0 ? (
            <div className="run-group">
              <div className="run-group-head">
                <span className="lbl">
                  Working <span className="run-group-count">{workingCount}</span>
                </span>
              </div>
              {handed.needs.map(renderHanded)}
              {runningRows.map(renderRun)}
              {handed.working.map(renderHanded)}
              {shells.map(renderShell)}
            </div>
          ) : null}
          {reviewCount > 0 ? (
            <div className="run-group">
              <FocusRow className="run-group-head">
                <span className="lbl">
                  Ready for review <span className="run-group-count">{reviewCount}</span>
                </span>
                <button
                  type="button"
                  className="run-mark"
                  onClick={() =>
                    onReviewed([...groups.review, ...handed.review].map((row) => row.key))
                  }
                >
                  Mark reviewed
                </button>
              </FocusRow>
              {groups.review.map(renderRun)}
              {handed.review.map(renderHanded)}
            </div>
          ) : null}
          {doneCount > 0 ? (
            <details
              className="run-done"
              open={doneOpen}
              onToggle={(event) => setDoneOpen(event.currentTarget.open)}
            >
              <summary className="lbl">
                Done <span className="run-group-count">{doneCount}</span>
              </summary>
              {groups.done.map(renderRun)}
              {handed.done.map(renderHanded)}
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}
