/**
 * useKanbanRead: the Kanban read loop. One pass (listing, metadata batches, bodies one at a time,
 * Bots list) runs at a time; a `request()` while a pass is running queues exactly one more rather
 * than aborting the pass in flight, so changes faster than one pass can't starve it.
 *
 * A pass only reads a held, non-Needs-you body again when its listed modified time moved; a
 * Needs-you body is always read fresh. `bodies` and the runner-local `bodyAt` (each body's last
 * read-succeeded modified time) are trimmed at commit to exactly `kanbanBodyRefs`, so a card that
 * leaves the body set (e.g. to cancelled) loses its cached body. `waitingSince` tracks, per Needs-you
 * card, the first modified time Kanban saw it waiting at — kept through later edits, dropped once
 * the card stops waiting (or, if it is only transiently unread this pass — see `lastReadable`
 * below — kept through the unread lane too, so it does not lose its place before `kanbanLanes`
 * even sees it return).
 *
 * After the body loop, the names a held body waits on (`cardWaits`) that have no card in `kanban/`
 * but one in `ARCHIVE_FOLDER` (from the same entries response) are read with more
 * `api.metadata` calls, `KANBAN_BATCH` refs each, into `archive` (name to ref and status).
 * `reading` stays true until they settle; a failed call keeps the previous map.
 *
 * On a later pass, a ref whose fresh metadata item reports a transient mid-write hiccup (`state`
 * `changed`/`unknown`, or `unreadable` with `reason` `missing_note`/`target_busy`/`read_failed` —
 * a note moving, locked, or failing mid-read) and that read readable in the last committed pass
 * keeps that previous item for this one pass, via the runner-local `lastReadable` map (the items
 * the last commit read readable, like `bodies`/`bodyAt`): the card stays in its lane and in
 * Needs-you with its old content rather than flashing to unread, and the pass counts as unclean
 * so it retries soon. A miss that repeats on the retry shows the card as unread.
 *
 * `botsApi` and `nowMs` are read through refs, kept current every render, so a pass started
 * earlier always uses the latest values without needing the effect to restart. `request` keeps one
 * identity across renders, the same technique `useCardAnswer` uses for `answer`/`undo`. The Bots
 * list is requested at the top of the pass, same as everything else, but its own success/failure
 * handler is attached right there too — not deferred to a later await — so it applies `bots` the
 * moment it resolves (not only once the body loop, which can run up to 128 reads, finishes) and so
 * its rejection on an abort mid-flight is always handled, never left to surface as an unhandled
 * rejection just because the rest of the pass returned early.
 *
 * A single runner (one `AbortController`, one retry timer, one failure count) lives for as long as
 * `(api, workspaceId)` stay the same; it is torn down and replaced whenever either changes. Within
 * one runner: the first pass ("first load", no lanes committed yet) reports a listing throw as
 * `error` and still commits a batch throw's partial items.
 * Once lanes exist, a later pass's listing or batch throw is a "hard failure" that leaves state
 * untouched (the lanes stay on screen) rather than erasing them; two hard failures in a row mark
 * the state `stale`, cleared by the next clean pass. A pass that neither throws nor misses a
 * body or a new workspace's Bots, keeps no stale item in place of a fresh one, and whose lanes carry no
 * `retry`/`stopped`/`changed` card, is clean and resets the failure count; anything else schedules
 * a retry after `KANBAN_RETRY_MS * 2 ** (failures - 1)`, capped at `KANBAN_RETRY_MAX_MS`. A pass
 * that throws somewhere not already guarded (a bug in a pure helper, say) is caught at the outer
 * `runPass` and counted the same way, so `running` always clears and later requests never just
 * pile up unseen.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { folderListing } from "../../state/folderListing";
import { metadataRef, type VaultApi, type VaultMetadataItem } from "../../state/vaultApi";
import { withProofKeys } from "./cardChecks";
import { type CardRead, cardsByName, cardWaits, nameOf, readCard } from "./kanbanBody";
import {
  KANBAN_BATCH,
  KANBAN_BODY_CAP,
  type KanbanLane,
  type KanbanListing,
  kanbanBodyRefs,
  kanbanLanes,
  kanbanListing,
  kanbanNeedsYou,
  kanbanReadRefs,
  LANDING_WAIT_MS,
  type UnreadCode,
} from "./kanbanCards";

export const KANBAN_RETRY_MS = 1_000;
export const KANBAN_RETRY_MAX_MS = 30_000;
export const ARCHIVE_FOLDER = "90-archive/kanban";

/** A waited card found only in the archive: its ref and its status (null when unreadable). */
export interface ArchivedCard {
  ref: string;
  status: string | null;
  read?: CardRead;
}

export type KanbanReadState =
  | { phase: "loading" }
  | { phase: "error" }
  | {
      phase: "ready";
      workspaceId: string;
      listing: KanbanListing;
      items: ReadonlyMap<string, VaultMetadataItem>;
      bodies: ReadonlyMap<string, CardRead>;
      reading: boolean;
      stale: boolean;
      /** Per Needs-you card, the modified time Kanban first saw it waiting at. */
      waitingSince: ReadonlyMap<string, number>;
      /** Archived cards some held body waits on, by name (file name without `.md`). */
      archive: ReadonlyMap<string, ArchivedCard>;
    };

export interface UseKanbanReadOptions {
  api: Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  botsApi?: Pick<BotsApi, "list">;
  /** Bumped by the caller for each `kanban.changed` frame naming this workspace. */
  changes: number;
  online: boolean;
  nowMs?: number;
  readDone?: boolean;
}

export interface UseKanbanReadResult {
  state: KanbanReadState;
  bots: BotRow[];
  /** The registered projects of the same Bots list read, project slug to workspace id; empty when
   * the server sends none. */
  projects: ReadonlyMap<string, string>;
  /** True only after the last Bots list read succeeded. */
  botsRead: boolean;
  serverRunner: boolean;
  /** This vault's cards the server holds for the owner's Start, from the same list read. */
  waiting: ReadonlySet<string>;
  request: () => void;
}

/** Unread codes a retry can clear on its own, with no owner action: a transient read hiccup
 * rather than an unsupported shape or a name/cap the vault can't change by reading again. */
const RETRY_UNREAD_CODES: ReadonlySet<UnreadCode> = new Set(["retry", "stopped", "changed"]);

function hasRetryCard(lanes: readonly KanbanLane[]): boolean {
  return lanes.some((lane) =>
    lane.cards.some((card) => card.unread !== null && RETRY_UNREAD_CODES.has(card.unread.code)),
  );
}

/** The archived card refs of one entries response, by name; empty when the listing is unusable. */
function archivedByName(raw: Record<string, unknown>): Map<string, string> {
  const names = new Map<string, string>();
  try {
    const rows = folderListing(raw, ARCHIVE_FOLDER, true).entries.flatMap(({ ref }) =>
      metadataRef(ref) ? [{ ref }] : [],
    );
    for (const [name, row] of cardsByName(rows)) {
      if (row) names.set(name, row.ref);
    }
  } catch {
    // an unusable archive listing leaves no archived names
  }
  return names;
}

function isReadableItem(item: VaultMetadataItem | undefined): boolean {
  const front = item?.display_metadata?.frontmatter_state;
  return front === "ready" || front === "absent";
}

/** `unreadable` reasons a retry alone can clear: the note moved, is locked, or failed mid-read —
 * as opposed to a shape the vault refuses outright (`private_path`, `note_too_large`, ...). */
const TRANSIENT_UNREADABLE_REASONS: ReadonlySet<string> = new Set([
  "missing_note",
  "target_busy",
  "read_failed",
]);

/** A metadata item reporting a transient mid-write hiccup: the note moved, is locked, or
 * failed mid-read, rather than a durable problem a retry alone cannot fix. */
function isTransientMiss(item: VaultMetadataItem): boolean {
  if (item.state === "changed" || item.state === "unknown") return true;
  return (
    item.state === "unreadable" &&
    item.reason !== null &&
    TRANSIENT_UNREADABLE_REASONS.has(item.reason)
  );
}

export function useKanbanRead({
  api,
  workspaceId,
  botsApi,
  changes,
  online,
  nowMs,
  readDone = true,
}: UseKanbanReadOptions): UseKanbanReadResult {
  const [state, setState] = useState<KanbanReadState>({ phase: "loading" });
  const [bots, setBots] = useState<BotRow[]>([]);
  const [botsFor, setBotsFor] = useState<string | null>(null);
  const botsRead = botsFor === workspaceId;
  const [serverRunner, setServerRunner] = useState(false);
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
  const [projects, setProjects] = useState<ReadonlyMap<string, string>>(new Map());

  const botsApiRef = useRef(botsApi);
  botsApiRef.current = botsApi;
  const nowMsRef = useRef(nowMs);
  nowMsRef.current = nowMs;
  // Read once, at setup, only to decide whether a new (api, workspaceId) runner keeps the last
  // one's lanes (an api-identity change with the same workspace) or starts at loading (a
  // different workspace) — a ref so the effect below does not need `state` as a dependency.
  const stateRef = useRef(state);
  stateRef.current = state;

  // `request` keeps one identity; it delegates to whichever runner the effect below currently owns.
  const requestImplRef = useRef<() => void>(() => {});
  const request = useCallback((): void => {
    requestImplRef.current();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const now = stateRef.current;
    const priorReady = now.phase === "ready" && now.workspaceId === workspaceId ? now : null;
    if (!priorReady) setState({ phase: "loading" });
    let hasLanes = priorReady !== null;
    let running = false;
    let queued = false;
    let failures = 0;
    let hardFailures = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Runner-local bookkeeping, kept across passes but never itself exposed as React state:
    // `bodies` mirrors the published map so a held/unheld decision never has to wait on a render;
    // `bodyAt` is each held body's modified time as of its last successful read; `lastReadable` is
    // the metadata items the last commit read readable, for a transient miss on the next pass
    // to fall back to.
    const bodies = new Map<string, CardRead>(priorReady?.bodies ?? []);
    const bodyAt = new Map<string, number>();
    let waitingSince = new Map<string, number>(priorReady?.waitingSince ?? []);
    let archive = new Map<string, ArchivedCard>(priorReady?.archive ?? []);
    let lastReadable = new Map<string, VaultMetadataItem>(
      priorReady ? [...priorReady.items].filter(([, item]) => isReadableItem(item)) : [],
    );

    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    function finishPass(clean: boolean, hardFailure: boolean): void {
      running = false;
      failures = clean ? 0 : failures + 1;
      hardFailures = hardFailure ? hardFailures + 1 : 0;
      if (hardFailures >= 2) {
        setState((now) => (now.phase === "ready" ? { ...now, stale: true } : now));
      }
      if (queued) {
        queued = false;
        void runPass();
        return;
      }
      if (failures > 0) {
        const delay = Math.min(KANBAN_RETRY_MAX_MS, KANBAN_RETRY_MS * 2 ** (failures - 1));
        timer = setTimeout(() => {
          timer = null;
          void runPass();
        }, delay);
      }
    }

    // Keep the visible card text through a transient read failure without retaining authority
    // to land it or satisfy another card's waits with the previous read's proof.
    function invalidateProof(): void {
      for (const [ref, read] of bodies) {
        if (read.proofKey)
          bodies.set(ref, { source: read.source, sha256: read.sha256, body: read.body });
      }
      for (const [name, { ref, status }] of archive) archive.set(name, { ref, status });
      setState((now) =>
        now.phase === "ready"
          ? { ...now, bodies: new Map(bodies), archive: new Map(archive) }
          : now,
      );
    }

    async function attemptPass(): Promise<void> {
      const firstLoad = !hasLanes;
      let threw = false;
      let missedBody = false;
      let missedBots = false;

      // The handlers are attached here, at pass start, not deferred to a later await — so the
      // list applies the moment it resolves (not only once the body loop ends) and its rejection
      // on an abort mid-flight is always handled, even if the rest of this pass returns early and
      // never reaches the `await botsPending` below.
      const botsClient = botsApiRef.current;
      setBotsFor(null);
      const botsPending = botsClient
        ? botsClient.list(signal).then(
            (list) => {
              if (signal.aborted) return;
              setServerRunner(list.card_runner === true);
              setBots(list.bots);
              setWaiting(
                new Set(
                  (list.kanban_waiting ?? [])
                    .filter((item) => item.workspace_id === workspaceId)
                    .map((item) => item.ref),
                ),
              );
              setProjects(new Map((list.projects ?? []).map((p) => [p.slug, p.workspace_id])));
              setBotsFor(workspaceId);
            },
            () => {
              // Preserve fresh metadata, but retry until run ownership is known again.
              missedBots = true;
              if (!signal.aborted) setBotsFor(null);
            },
          )
        : null;

      let listing: KanbanListing | null = null;
      let archiveNames = new Map<string, string>();
      try {
        const raw = await api.entries(workspaceId, undefined, signal);
        listing = kanbanListing(raw);
        archiveNames = archivedByName(raw);
      } catch {
        threw = true;
      }
      if (signal.aborted) return;

      const items = new Map<string, VaultMetadataItem>();
      if (listing) {
        const refs = kanbanReadRefs(listing.refs);
        try {
          for (
            let from = 0;
            api.metadata && !signal.aborted && from < refs.length;
            from += KANBAN_BATCH
          ) {
            const batch = await api.metadata(
              workspaceId,
              refs.slice(from, from + KANBAN_BATCH),
              signal,
            );
            for (const entry of batch.items) items.set(entry.ref, entry);
          }
        } catch {
          threw = true;
        }
      }
      if (signal.aborted) return;

      // First load always commits (even a partial batch, as today's read did); a later pass
      // commits only on a clean listing+metadata fetch — a throw there is a hard failure instead.
      if (!(listing && (firstLoad || !threw))) {
        if (firstLoad) setState({ phase: "error" });
        else invalidateProof();
        await botsPending;
        if (signal.aborted) return;
        finishPass(false, !firstLoad);
        return;
      }

      // Only items that read readable this pass are remembered, so the fallback below lasts one
      // pass: a miss that repeats shows the card as unread instead of keeping stale content.
      const freshReadable = new Map<string, VaultMetadataItem>();
      for (const [ref, item] of items) if (isReadableItem(item)) freshReadable.set(ref, item);

      // A later pass's transient miss (the note moving, locked, or failing mid-read) falls
      // back to the ref's last readable item instead, so the card does not flash to unread.
      let keptStaleItem = false;
      if (!firstLoad) {
        for (const [ref, item] of items) {
          if (!isTransientMiss(item)) continue;
          const previous = lastReadable.get(ref);
          if (previous) {
            items.set(ref, previous);
            keptStaleItem = true;
          }
        }
      }
      lastReadable = freshReadable;

      const lanes = kanbanLanes(listing, items, nowMsRef.current ?? Date.now());

      const bodyRefs = kanbanBodyRefs(
        readDone ? lanes : lanes.filter((lane) => lane.id !== "done"),
        listing,
      );
      const bodyRefSet = new Set(bodyRefs);
      // Drop a held body (and its remembered time) once its card leaves the body set entirely —
      // moved to cancelled/other, or past the listing/body caps.
      for (const ref of [...bodies.keys()]) if (!bodyRefSet.has(ref)) bodies.delete(ref);
      for (const ref of [...bodyAt.keys()]) if (!bodyRefSet.has(ref)) bodyAt.delete(ref);

      const needsYouCards = kanbanNeedsYou(lanes, listing);
      const needsYouRefs = new Set(needsYouCards.map((card) => card.ref));
      const doneRefs = new Set(
        lanes.find((lane) => lane.id === "done")?.cards.map((card) => card.ref),
      );
      const toRead = bodyRefs.filter((ref) => {
        if (needsYouRefs.has(ref) || doneRefs.has(ref) || !bodies.has(ref)) return true;
        const modifiedAt = listing.modified.get(ref);
        // ponytail: a todo/working card whose text changes with an unchanged file time keeps
        // its old text until the next visit — the listed modified time is the only "did it
        // change" signal available here; upgrade path, if that ever matters, is a real content
        // hash from the vault instead of relying on mtime.
        return !(typeof modifiedAt === "number" && modifiedAt === bodyAt.get(ref));
      });

      const nextWaitingSince = new Map<string, number>();
      for (const card of needsYouCards) {
        const value = waitingSince.get(card.ref) ?? listing.modified.get(card.ref);
        if (value !== undefined) nextWaitingSince.set(card.ref, value);
      }
      // A ref that still lands in the unread lane this pass (for any reason the fallback
      // above does not already keep readable) keeps whatever waiting-since time it already had,
      // so a card does not lose its place in line just because this one pass could not read it.
      for (const card of lanes.find((lane) => lane.id === "unread")?.cards ?? []) {
        const kept = waitingSince.get(card.ref);
        if (kept !== undefined) nextWaitingSince.set(card.ref, kept);
      }
      waitingSince = nextWaitingSince;

      // Never carry a completed wait across a rename or a change of preferred file.
      // A failed read may keep the old status only for the same archived ref.
      archive = new Map([...archive].filter(([name, card]) => archiveNames.get(name) === card.ref));
      const note = api.note;
      const willRead = note !== undefined && toRead.length > 0;
      hasLanes = true;
      setState({
        phase: "ready",
        workspaceId,
        listing,
        items,
        bodies: new Map(bodies),
        waitingSince,
        archive: new Map(archive),
        reading: willRead,
        stale: false,
      });

      if (note && toRead.length > 0) {
        // One body at a time, needs-you first. A throw or an unparseable body leaves that card
        // for the retry pass; the rest are still read.
        for (const ref of toRead) {
          if (signal.aborted) return;
          let raw: Record<string, unknown>;
          try {
            raw = await note(workspaceId, ref, signal);
          } catch {
            missedBody = true;
            continue;
          }
          let read = readCard(raw);
          if (read === null) {
            missedBody = true;
            continue;
          }
          if (signal.aborted) return;
          if (needsYouRefs.has(ref) || doneRefs.has(ref)) {
            read = await withProofKeys(read);
            if (signal.aborted) return;
          }
          bodies.set(ref, read);
          const modifiedAt = listing.modified.get(ref);
          if (typeof modifiedAt === "number") bodyAt.set(ref, modifiedAt);
          else bodyAt.delete(ref);
          setState((now) => (now.phase === "ready" ? { ...now, bodies: new Map(bodies) } : now));
        }
      }
      if (signal.aborted) return;

      if (missedBody || keptStaleItem || threw) invalidateProof();

      // A card waiting on an archived card is read by its archived status: metadata calls for
      // the waited names found only in the archive. `reading` stays true until they settle; a
      // failed call keeps the previous map.
      const kanbanNames = new Set(listing.refs.map(nameOf));
      const waitedRefs = new Map<string, string>(); // archive ref to the waited name
      for (const read of bodies.values()) {
        for (const name of cardWaits(read.source)) {
          const ref = archiveNames.get(name);
          if (ref !== undefined && !kanbanNames.has(name)) waitedRefs.set(ref, name);
        }
      }
      if (api.metadata && waitedRefs.size > 0) {
        setState((now) => (now.phase === "ready" ? { ...now, reading: true } : now));
        try {
          const read = new Map<string, ArchivedCard>();
          let remaining = KANBAN_BODY_CAP - toRead.length;
          const refs = [...waitedRefs.keys()];
          for (let from = 0; from < refs.length; from += KANBAN_BATCH) {
            const asked = refs.slice(from, from + KANBAN_BATCH);
            const batch = await api.metadata(workspaceId, asked, signal);
            for (const entry of batch.items) {
              if (signal.aborted) return;
              const name = waitedRefs.get(entry.ref);
              if (name === undefined) continue;
              if (isTransientMiss(entry)) {
                // Held by a sync client, say: the status read before stands until the retry, never
                // its proof.
                missedBody = true;
                const before = archive.get(name);
                read.set(name, {
                  ref: entry.ref,
                  status: before?.ref === entry.ref ? before.status : null,
                });
                continue;
              }
              const status = isReadableItem(entry)
                ? (entry.display_metadata?.status ?? null)
                : null;
              const archived: ArchivedCard = { ref: entry.ref, status };
              if (status === "done" && api.note && remaining > 0) {
                remaining--;
                const note = readCard(await api.note(workspaceId, entry.ref, signal));
                if (note) archived.read = await withProofKeys(note);
              }
              read.set(name, archived);
            }
          }
          archive = read;
        } catch {
          // Keep the previous statuses, never a stale proof or an owner closing line.
          for (const [name, { ref, status }] of archive) archive.set(name, { ref, status });
          threw = true;
        }
        if (signal.aborted) return;
      } else {
        archive = new Map();
      }
      const settled = archive;
      setState((now) =>
        now.phase === "ready" ? { ...now, archive: settled, reading: false } : now,
      );

      await botsPending;
      if (signal.aborted) return;
      finishPass(
        !threw && !missedBody && !missedBots && !keptStaleItem && !hasRetryCard(lanes),
        false,
      );
    }

    async function runPass(): Promise<void> {
      running = true;
      try {
        await attemptPass();
      } catch {
        // A bug in a pure helper (kanbanLanes, kanbanBodyRefs, ...) must not leave `running` true
        // forever — that would make every later request() just queue, with nothing to ever run it.
        if (signal.aborted) return;
        finishPass(false, false);
      }
    }

    requestImplRef.current = (): void => {
      if (running) {
        queued = true;
        return;
      }
      clearTimer();
      void runPass();
    };
    void runPass();

    return () => {
      controller.abort();
      clearTimer();
      requestImplRef.current = () => {};
    };
  }, [api, workspaceId, readDone]);

  // `changes` differs from the last value seen (updated below on every difference, not pinned to
  // the mount value) → one more pass.
  const lastChangesRef = useRef(changes);
  useEffect(() => {
    if (changes !== lastChangesRef.current) {
      lastChangesRef.current = changes;
      request();
    }
  }, [changes, request]);

  // The server pushes card changes. Catch up when Kanban returns to the foreground,
  // including missed desktop notifications while the computer was asleep.
  useEffect(() => {
    function resume() {
      if (online && document.visibilityState === "visible") request();
    }
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [online, request]);

  // Reconnecting (false -> true only) re-reads once.
  const lastOnlineRef = useRef(online);
  useEffect(() => {
    if (online && !lastOnlineRef.current) request();
    lastOnlineRef.current = online;
  }, [online, request]);

  return { state, bots, projects, botsRead, serverRunner, waiting, request };
}

/** Refresh Kanban and the badge when the next held card crosses 24 hours. */
export function useLandingTime(bots: readonly BotRow[], workspaceId: string): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const current = Math.max(now, Date.now());
    const alarms = bots
      .filter((bot) => bot.workspace_id === workspaceId)
      .flatMap((bot) => bot.kanban_runs ?? bot.card_runs ?? [])
      .concat(bots.flatMap((bot) => (bot.kanban_removed ?? []).map((item) => item.run)))
      .flatMap((run) => (run.landing_at ? [Date.parse(run.landing_at) + LANDING_WAIT_MS] : []));
    const next = Math.min(...alarms.filter((time) => time > current));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(next - current + 1, LANDING_WAIT_MS),
    );
    return () => clearTimeout(timer);
  }, [bots, workspaceId, now]);
  return Math.max(now, Date.now());
}
