/**
 * What the right rail's Explorer reads, one hook per source. Every read here waits for the read key
 * of `state/explorerReads.ts` (0 = never read), so a hidden Explorer and a view that is not in front
 * read nothing. A newer key aborts the older read, a workspace or Bot switch aborts and forgets the
 * old one, and an answer that arrives after its abort is dropped. No hook arms a timer except the
 * Find box's debounce.
 *
 * In flight at once: one tree queue (`useDirListing.reload` reads one folder at a time), one changes
 * read and one search; the server allows four code requests at a time. `expand` is outside that
 * queue: it reads a folder never read before with `useDirListing.load`, so a click made during a
 * re-read adds one tree request beside the queue's (two tree, one changes, one search: the cap of
 * four), and clicks on several unread folders in quick succession each add their own.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CodeApi,
  CodeApiError,
  type CodeSearch,
  type CodeTree,
} from "../../clients/code/codeApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import {
  type ChatMarks,
  changedPaths,
  codeLetters,
  type DirMap,
  type DirStatus,
  type GitLetter,
  listedIn,
  pathKey,
  type TreeChild,
} from "../../state/explorerTree";
import { folderListing } from "../../state/folderListing";
import type { VaultApi } from "../../state/vaultApi";
import { type BotMemoryRow, listBotMemory } from "../Bots/botMemory";
import { type Dir, useDirListing } from "../Workbench/useDirListing";

const NO_LETTERS: ReadonlyMap<string, GitLetter> = new Map();
const NO_PATHS: ReadonlySet<string> = new Set();
const NO_DIRS: DirMap = new Map();
const codeOf = (error: unknown): string =>
  error instanceof CodeApiError ? error.code : "unavailable";

function children(entries: CodeTree["entries"]): TreeChild[] | "links" {
  // A link or another special entry is not something the opener can show, as FileTree lists them as plain text.
  const out: TreeChild[] = [];
  for (const e of entries) {
    if (e.type === "dir") out.push({ name: e.name, dir: true });
    else if (e.type === "file") out.push({ name: e.name, dir: false });
  }
  return out.length === 0 && entries.length > 0 ? "links" : out;
}

function toDirMap(raw: Readonly<Record<string, Dir>>, asked: boolean): DirMap {
  const out = new Map<string, readonly TreeChild[] | DirStatus>();
  for (const [path, dir] of Object.entries(raw)) {
    if (dir.phase === "loading") out.set(path, "loading");
    else if (dir.phase === "error")
      out.set(path, dir.code === "root_unavailable" ? "gone" : "error");
    else out.set(path, children(dir.entries));
  }
  // A reload keeps what it shows, so between the first ask and the first answer the root has no entry yet.
  if (asked && !out.has("")) out.set("", "loading");
  return out;
}

export interface CodeSource {
  /** "" is the root; a folder not read is absent. */
  dirs: DirMap;
  /** Folders whose listing the server cut at its entry limit; their children are in `dirs`. */
  truncated: ReadonlySet<string>;
  letters: ReadonlyMap<string, GitLetter>;
  /** The changes route's code, "unknown" for a status git could not read; null when fine or never asked. */
  changesError: string | null;
  /** The first changes read has not answered yet: no letter is not "nothing changed". */
  changesLoading: boolean;
  /** The server cut the changes at its limit, so some letters are missing. */
  changesCut: boolean;
  /** Reads a folder not read yet; only after a first read. */
  expand(path: string): void;
  /** Runs the whole read again (tree and changes); only after a first read. */
  retry(): void;
}

interface Changes {
  letters: ReadonlyMap<string, GitLetter>;
  error: string | null;
  cut: boolean;
}

/** A code folder's tree (This chat, Project's main checkout) and git letters. A key reads the root,
 * then every open folder, one request at a time, and the changes when the folder is trusted; an
 * untrusted folder has a tree and no letters (the route refuses it) and `changesError` stays null. */
export function useCodeSource(input: {
  api: CodeApi;
  workspaceId: string;
  trusted: boolean;
  readKey: number;
  open: readonly string[];
}): CodeSource {
  const { api, workspaceId, trusted, readKey, open } = input;
  const { dirs: raw, load, reload } = useDirListing(api, workspaceId, { auto: false });
  const [changes, setChanges] = useState<Changes | null>(null);
  const changesRead = useRef<AbortController | null>(null);
  // The workspace a read was started for: what `raw` holds before that belongs to no read of this folder.
  const [asked, setAsked] = useState<string | null>(null);
  // The latest inputs for a read that starts from a key or a click, not from a render.
  const live = useRef({ api, workspaceId, trusted, open, readKey, raw, load, reload, asked });
  live.current = { api, workspaceId, trusted, open, readKey, raw, load, reload, asked };

  // Which read each folder's listing came from: a folder left out of a read (closed) keeps its
  // older stamp, so opening it again reads it.
  const reads = useRef(0);
  const stamps = useRef(new Map<string, number>());

  const read = useCallback(() => {
    const now = live.current;
    setAsked(now.workspaceId);
    reads.current += 1;
    for (const path of ["", ...now.open]) stamps.current.set(path, reads.current);
    now.reload(["", ...now.open]);
    changesRead.current?.abort();
    changesRead.current = null;
    if (!now.trusted) {
      setChanges(null);
      return;
    }
    const controller = new AbortController();
    changesRead.current = controller;
    now.api.changes(now.workspaceId, controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setChanges(
          answer.state === "unknown"
            ? { letters: NO_LETTERS, error: "unknown", cut: false }
            : { letters: codeLetters(answer), error: null, cut: answer.truncated },
        );
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setChanges({ letters: NO_LETTERS, error: codeOf(error), cut: false });
      },
    );
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a read starts from the key alone; `read` takes the rest from `live`
  useEffect(() => {
    if (readKey > 0) read();
  }, [readKey]);

  // A folder trusted while the source is shown has git letters to read now, not at the next key.
  const wasTrusted = useRef(trusted);
  // biome-ignore lint/correctness/useExhaustiveDependencies: trust is the trigger; `read` takes the rest from `live`
  useEffect(() => {
    const before = wasTrusted.current;
    wasTrusted.current = trusted;
    if (trusted && !before && live.current.readKey > 0) read();
  }, [trusted]);

  // A new folder is another tree: its changes answer must not land on the old one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the api and the workspace are the trigger
  useEffect(() => {
    return () => {
      stamps.current.clear();
      changesRead.current?.abort();
      changesRead.current = null;
      setChanges(null);
      setAsked(null);
    };
  }, [api, workspaceId]);

  const expand = useCallback((path: string) => {
    const now = live.current;
    if (now.readKey === 0 || now.asked !== now.workspaceId) return;
    if (now.raw[path] !== undefined && stamps.current.get(path) === reads.current) return;
    stamps.current.set(path, reads.current);
    now.load(path);
  }, []);
  const retry = useCallback(() => {
    if (live.current.readKey > 0) read();
  }, [read]);

  const mine = asked === workspaceId;
  const dirs = useMemo(() => (mine ? toDirMap(raw, true) : NO_DIRS), [raw, mine]);
  const truncated = useMemo(() => {
    const out = new Set<string>();
    if (mine)
      for (const [path, dir] of Object.entries(raw))
        if (dir.phase === "ready" && dir.truncated) out.add(path);
    return out.size === 0 ? NO_PATHS : out;
  }, [raw, mine]);

  const letters = trusted && changes ? changes.letters : NO_LETTERS;
  const changesError = trusted && changes ? changes.error : null;
  const changesLoading = trusted && mine && !changes;
  const changesCut = trusted && changes?.cut === true;
  // One object per real change: a caller's memo keyed on the source must not re-run on every render
  // (each keystroke in a dirty editor re-renders the Explorer body, shown or not).
  return useMemo(
    () => ({
      dirs,
      truncated,
      letters,
      changesError,
      changesLoading,
      changesCut,
      expand,
      retry,
    }),
    [dirs, truncated, letters, changesError, changesLoading, changesCut, expand, retry],
  );
}

/** True when a listed folder on the way to `path` does not hold the next part of it. */
function goneFrom(dirs: DirMap, path: string): boolean {
  let parent = "";
  for (const part of path.split("/")) {
    const listed = listedIn(dirs, parent);
    if (!listed) return false;
    const child = listed.find((entry) => pathKey(entry.name) === pathKey(part));
    if (!child) return true;
    parent = parent === "" ? child.name : `${parent}/${child.name}`;
  }
  return false;
}

/** Changed only in a code view: files with a git letter or changed by this chat, in the tree's
 * spelling where the tree has listed them (`untrackedFolders` has the folders). A file whose folder was never opened has no listing, and
 * once it is committed no letter either: it comes in the chat's own spelling, unless a listed folder
 * shows that it is gone. */
export function changedAmong(
  dirs: DirMap,
  letters: ReadonlyMap<string, GitLetter>,
  marks: ChatMarks | null,
): string[] {
  const among = new Set<string>(letters.keys());
  for (const [ref, value] of dirs) {
    if (typeof value === "string") continue;
    for (const child of value)
      if (!child.dir) among.add(ref === "" ? child.name : `${ref}/${child.name}`);
  }
  const out = changedPaths(letters, marks, [...among]);
  if (marks && marks.changed.size > 0) {
    const known = new Set([...among].map(pathKey));
    for (const [key, path] of marks.changed)
      if (!known.has(key) && !goneFrom(dirs, path)) out.push(path);
  }
  return out;
}

export interface CodeFind {
  hits: string[];
  truncated: boolean;
  error: string | null;
}

/** The Find box over a trusted code folder: the search route 250 ms after typing stops (at most 50
 * hits, the route's cap). null while the query is blank, the folder is not searchable, or the answer
 * for the query typed is still on its way. */
export function useCodeFind(input: {
  api: CodeApi;
  workspaceId: string;
  query: string;
  enabled: boolean;
  delayMs?: number;
  /** The code body's read key: a new one searches again, so a reply's files show up in the hits. */
  readKey?: number;
  /** Retry's count: a new one searches again and drops the answer it was pressed on. */
  attempt?: number;
}): CodeFind | null {
  const { api, workspaceId, query, enabled, delayMs = 250, readKey = 0, attempt = 0 } = input;
  const q = query.trim();
  const [answer, setAnswer] = useState<
    (CodeFind & { workspaceId: string; q: string; attempt: number }) | null
  >(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new read key is the trigger to search again
  useEffect(() => {
    if (!enabled || !q) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const done = (found: CodeSearch | null, error: string | null) => {
        if (controller.signal.aborted) return;
        setAnswer({
          workspaceId,
          q,
          attempt,
          hits: found?.hits ?? [],
          truncated: found?.truncated ?? false,
          error,
        });
      };
      api.search(workspaceId, q, controller.signal).then(
        (found) => done(found, null),
        (error: unknown) => done(null, codeOf(error)),
      );
    }, delayMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, workspaceId, enabled, q, delayMs, readKey, attempt]);

  if (!enabled || !q || !answer || answer.workspaceId !== workspaceId || answer.q !== q)
    return null;
  if (answer.attempt !== attempt) return null;
  return { hits: answer.hits, truncated: answer.truncated, error: answer.error };
}

export type SourcePhase = "idle" | "loading" | "ready" | "error";

export interface VaultSource {
  phase: SourcePhase;
  paths: string[];
  partial: boolean;
  omitted: number;
  /** Reads the notes again (not App's rails); only after a first read. */
  retry(): void;
}

interface VaultState {
  workspaceId: string;
  phase: "loading" | "ready" | "error";
  paths: string[];
  partial: boolean;
  omitted: number;
}

const NO_NOTES: string[] = [];

/** The open vault's notes for the Vault view: `entries` once per key, whole (`folderListing` with
 * the empty prefix), and `onRead` once per key so App can refresh the vault's rails alongside. */
export function useVaultSource(input: {
  api: Pick<VaultApi, "entries">;
  workspaceId: string;
  readKey: number;
  onRead?: () => void;
}): VaultSource {
  const { api, workspaceId, readKey } = input;
  const [state, setState] = useState<VaultState | null>(null);
  const reading = useRef<AbortController | null>(null);
  const live = useRef(input);
  live.current = input;

  const fetchNotes = useCallback(() => {
    const { api: vault, workspaceId: id } = live.current;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    // The old rows stay up while the next read runs.
    setState((was) =>
      was && was.workspaceId === id
        ? { ...was, phase: "loading" }
        : { workspaceId: id, phase: "loading", paths: NO_NOTES, partial: false, omitted: 0 },
    );
    vault.entries(id, undefined, controller.signal).then(
      (body) => {
        if (controller.signal.aborted) return;
        try {
          const listing = folderListing(body, "", false);
          setState({
            workspaceId: id,
            phase: "ready",
            paths: listing.entries.map((entry) => entry.ref as string),
            partial: listing.partial,
            omitted: listing.omitted,
          });
        } catch {
          setState({
            workspaceId: id,
            phase: "error",
            paths: NO_NOTES,
            partial: false,
            omitted: 0,
          });
        }
      },
      () => {
        if (controller.signal.aborted) return;
        setState({ workspaceId: id, phase: "error", paths: NO_NOTES, partial: false, omitted: 0 });
      },
    );
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a read starts from the key alone; `fetchNotes` takes the rest from `live`
  useEffect(() => {
    if (readKey === 0) return;
    live.current.onRead?.();
    fetchNotes();
  }, [readKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the api and the workspace are the trigger
  useEffect(() => {
    return () => {
      reading.current?.abort();
      reading.current = null;
      setState(null);
    };
  }, [api, workspaceId]);

  const retry = useCallback(() => {
    if (live.current.readKey > 0) fetchNotes();
  }, [fetchNotes]);

  const mine = state && state.workspaceId === workspaceId ? state : null;
  const phase = mine?.phase ?? "idle";
  const paths = mine?.paths ?? NO_NOTES;
  const partial = mine?.partial ?? false;
  const omitted = mine?.omitted ?? 0;
  return useMemo(
    () => ({ phase, paths, partial, omitted, retry }),
    [phase, paths, partial, omitted, retry],
  );
}

export interface BotMemoryInput {
  api: Pick<VaultApi, "entries" | "metadata">;
  workspaceId: string;
  botId: string;
  kept?: "vault" | "app";
}

export interface BotSource {
  memory: {
    /** "off": no vault to read memory from in this window. */
    phase: SourcePhase | "off";
    rows: BotMemoryRow[];
    partial: boolean;
    omitted: number;
  };
  skills: {
    phase: SourcePhase | "off";
    names: string[];
    partial: boolean;
  };
  retry(which: "memory" | "skills"): void;
}

interface MemoryState {
  owner: string;
  phase: "loading" | "ready" | "error";
  rows: BotMemoryRow[];
  partial: boolean;
  omitted: number;
}
interface SkillsState {
  owner: NativeAssetsApi;
  phase: "loading" | "ready" | "error";
  names: string[];
  partial: boolean;
}

const NO_ROWS: BotMemoryRow[] = [];
const NO_NAMES: string[] = [];

/** The Bot view's reads: Memory (`listBotMemory`) on every read key, Skills (the folder's catalog, the
 * source choice of SkillsSummary) only when `skillsKey` moves, which App moves on a show and a view
 * switch but not on a reply. Held worktrees come from App's own worktree list (`heldWorktrees`). */
export function useBotSource(input: {
  memory: BotMemoryInput | null;
  skills: NativeAssetsApi | null;
  readKey: number;
  skillsKey: number;
}): BotSource {
  const { memory, skills, readKey, skillsKey } = input;
  const owner = memory ? `${memory.workspaceId}\n${memory.botId}\n${memory.kept ?? "vault"}` : null;
  const [mem, setMem] = useState<MemoryState | null>(null);
  const [skl, setSkl] = useState<SkillsState | null>(null);
  const memRead = useRef<AbortController | null>(null);
  const sklRead = useRef<AbortController | null>(null);
  const live = useRef({ memory, skills, owner, readKey, skillsKey });
  live.current = { memory, skills, owner, readKey, skillsKey };

  const readMemory = useCallback(() => {
    const { memory: m, owner: who } = live.current;
    memRead.current?.abort();
    memRead.current = null;
    if (!m || !who) return;
    const controller = new AbortController();
    memRead.current = controller;
    setMem((was) =>
      was && was.owner === who
        ? { ...was, phase: "loading" }
        : { owner: who, phase: "loading", rows: NO_ROWS, partial: false, omitted: 0 },
    );
    listBotMemory(
      m.api,
      m.workspaceId,
      m.botId,
      controller.signal,
      () => !controller.signal.aborted,
      m.kept ?? "vault",
    ).then(
      (listing) => {
        if (controller.signal.aborted) return;
        setMem({
          owner: who,
          phase: "ready",
          rows: listing.rows,
          // A title that could not be read is no missing note: its row falls back to the file name.
          partial: listing.partial,
          omitted: listing.omitted,
        });
      },
      () => {
        if (controller.signal.aborted) return;
        setMem({ owner: who, phase: "error", rows: NO_ROWS, partial: false, omitted: 0 });
      },
    );
  }, []);

  const readSkills = useCallback(() => {
    const { skills: api } = live.current;
    sklRead.current?.abort();
    sklRead.current = null;
    if (!api) return;
    const controller = new AbortController();
    sklRead.current = controller;
    setSkl((was) =>
      was && was.owner === api
        ? { ...was, phase: "loading" }
        : { owner: api, phase: "loading", names: NO_NAMES, partial: false },
    );
    void (async () => {
      try {
        const sources = await api.sources(controller.signal);
        if (controller.signal.aborted) return;
        const source = sources.find((item) => item.scope === "workspace") ?? sources[0];
        if (!source) {
          setSkl({ owner: api, phase: "ready", names: NO_NAMES, partial: false });
          return;
        }
        const catalog = await api.catalog(source.source_id, controller.signal);
        if (controller.signal.aborted) return;
        setSkl({
          owner: api,
          phase: "ready",
          names: catalog.assets.filter((item) => item.kind === "skill").map((item) => item.name),
          partial: catalog.partial,
        });
      } catch {
        if (!controller.signal.aborted)
          setSkl({ owner: api, phase: "error", names: NO_NAMES, partial: false });
      }
    })();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a read starts from the key alone; `readMemory` takes the rest from `live`
  useEffect(() => {
    if (readKey > 0) readMemory();
  }, [readKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a read starts from the key alone; `readSkills` takes the rest from `live`
  useEffect(() => {
    if (skillsKey > 0) readSkills();
  }, [skillsKey]);

  // Another Bot, vault or folder is another read: abort the old one and forget its rows.
  const memoryApi = memory?.api;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `owner` and the api are the Bot's identity
  useEffect(() => {
    return () => {
      memRead.current?.abort();
      memRead.current = null;
      setMem(null);
    };
  }, [owner, memoryApi]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the api is the trigger
  useEffect(() => {
    return () => {
      sklRead.current?.abort();
      sklRead.current = null;
      setSkl(null);
    };
  }, [skills]);

  const retry = useCallback(
    (which: "memory" | "skills") => {
      if (which === "memory" && live.current.readKey > 0) readMemory();
      if (which === "skills" && live.current.skillsKey > 0) readSkills();
    },
    [readMemory, readSkills],
  );

  const m = memory && mem && mem.owner === owner ? mem : null;
  const s = skills && skl && skl.owner === skills ? skl : null;
  const memoryPhase = memory ? (m?.phase ?? "idle") : "off";
  const rows = m?.rows ?? NO_ROWS;
  const memoryPartial = m?.partial ?? false;
  const omitted = m?.omitted ?? 0;
  const skillsPhase = skills ? (s?.phase ?? "idle") : "off";
  const names = s?.names ?? NO_NAMES;
  const skillsPartial = s?.partial ?? false;
  return useMemo(
    () => ({
      memory: { phase: memoryPhase, rows, partial: memoryPartial, omitted },
      skills: { phase: skillsPhase, names, partial: skillsPartial },
      retry,
    }),
    [memoryPhase, rows, memoryPartial, omitted, skillsPhase, names, skillsPartial, retry],
  );
}

/** A Bot's held worktrees: every worktree still there whose Bot copy is this Bot's. The list covers
 * every vault, and the same seat has the same name in each, so a copy that names no Bot by id is
 * nobody's here. */
export function heldWorktrees(
  worktrees: readonly WorktreeJson[],
  botId: string | null,
): WorktreeJson[] {
  if (botId === null) return [];
  return worktrees.filter(
    (wt) => wt.state !== "removed" && wt.state !== "removing" && wt.bot_copy?.bot_id === botId,
  );
}
