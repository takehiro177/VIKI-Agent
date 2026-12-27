/** Durable, independent editor buffers. Every operation for one draft key shares one queue. */
import {
  type CommandInput,
  type CommandReceipt,
  type Draft,
  type DurableApi,
  DurableApiError,
} from "../clients/conversations/durableApi";
import type { Attachment } from "../turnInput";
import type { ChatContinuation } from "./chatHandoff";
import type { VaultExcerptPart } from "./excerptApi";

export type EditorStatus = "loading" | "saving" | "saved" | "conflict" | "unavailable";

/** Why a durable send was refused while the draft itself is safe: the actor would not
 * admit it, or the send history is full. Never set together with `status: "unavailable"`, which
 * means the save itself failed. */
export type DispatchRefusalCode =
  | "turn_running"
  | "stale_generation"
  | "closed"
  | "unsupported_attachment"
  | "attachment_unavailable"
  | "capacity";

export interface EditorEntry {
  key: string;
  text: string;
  attachments: readonly Attachment[];
  selectionStart: number;
  selectionEnd: number;
  revision: number;
  savedAt: string | null;
  status: EditorStatus;
  conflictRevision: number | null;
  conflictDraft: Draft | null;
  error: string | null;
  pendingCommand: CommandInput | null;
  lastReceipt: CommandReceipt | null;
  acceptedUncleared: boolean;
  backupKey: string | null;
  submitting: boolean;
  dispatchRefusal: DispatchRefusalCode | null;
}

export interface EditorSnapshot {
  selectedKey: string | null;
  editors: Readonly<Record<string, EditorEntry>>;
}

export interface EditorStore {
  getSnapshot(): EditorSnapshot;
  subscribe(listener: () => void): () => void;
  select(key: string): void;
  ensure(key: string): Promise<void>;
  edit(key: string, text: string, selectionStart?: number, selectionEnd?: number): void;
  attach(key: string, attachments: readonly Attachment[]): void;
  setSelection(key: string, start: number, end: number): void;
  flush(key: string): Promise<Draft | null>;
  /** The key is the target session UUID; the caller must already hold that session open.
   * `parts` are the vault excerpts of this turn: they reach the service on the submitted
   * draft revision, which is the only place a command reads its turn from. With `keepReceipt`,
   * a send that `admit` stops or the service definitely refuses puts back the `lastReceipt`
   * the record held before it; an ambiguous failure still leaves it null beside its pending
   * command. */
  submit(
    key: string,
    generation: string,
    submittedText?: string,
    attachments?: readonly Attachment[],
    parts?: readonly VaultExcerptPart[],
    admit?: () => boolean,
    options?: { keepReceipt?: boolean; continuation?: ChatContinuation },
  ): Promise<CommandReceipt | null>;
  /** GET only: never creates another native attempt, even when the receipt is missing. */
  recoverPending(key: string): Promise<CommandReceipt | null>;
  /** An explicit retry reuses the original command ID and immutable input. */
  retryPending(key: string): Promise<CommandReceipt | null>;
  /** An explicit review decision retains the draft text and unlocks a fresh turn. */
  releaseAccepted(key: string): void;
  /** Read a box that nobody sees anew and empty it, for the next message of a session that its
   * chat had left. It can hold words that were sent, or a send from before a reload whose end
   * this window never saw. False, and nothing changes: that send is still on its way. */
  renew(key: string): Promise<boolean>;
  /** Release a dedicated source's settled empty editor after its matching native turn closes. */
  releaseCompleted(key: string, expectedCommandId: string): boolean;
  capacityAvailable(key: string): boolean;
  /** Reads every settled editor again, after the stored drafts were deleted: an editor that holds
   * only what was stored would keep showing it, and its next save would name a revision that is
   * gone. Text that is not stored yet stays. */
  rereadStored(): void;
  reviewConflict(key: string): Promise<Draft | null>;
  /** Saves this window's draft over the one `reviewConflict` read. */
  keepLocal(key: string): Promise<void>;
}

export interface EditorStoreOptions {
  saveDelayMs?: number;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

interface SentSave {
  text: string;
  attachments: readonly Attachment[];
  parts: readonly VaultExcerptPart[];
}

interface RecordState extends EditorEntry {
  loaded: boolean;
  serial: number;
  savedText: string;
  savedAttachments: readonly Attachment[];
  /** The excerpts of the next send, as `submit` captured them. The chips themselves live in the
   * view, so `parts` is not restored from a loaded draft. */
  parts: readonly VaultExcerptPart[];
  /** What the stored revision holds, so a loaded or reconciled draft's excerpts read as a change
   * the next save clears: a window that shows no chip never submits a revision carrying one. */
  savedParts: readonly VaultExcerptPart[];
  /** Saves whose answer never came, the newest last: the service may hold one of them. */
  unheard: readonly SentSave[];
  /** The change serial the pending send's text had; `NEWER_TEXT` when the box already held other
   * words; null once a reload lost it. */
  pendingSerial: number | null;
  /** The stored revision of `backupKey`. */
  backupRevision: number;
}

const MAX_EDITORS = 64;
const NEWER_TEXT = -1;
const MAX_UNHEARD = 4;
const PENDING_PREFIX = "viki.editor.pending.";

function sameAttachments(a: readonly Attachment[], b: readonly Attachment[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameParts(a: readonly VaultExcerptPart[], b: readonly VaultExcerptPart[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The durable API refuses a draft whose text is larger than this (`MAX_TEXT_BYTES` there), but
 * only when the autosave runs. Code that adds text to a draft checks it first, so the refusal
 * reaches the place the text came from. */
export const MAX_DRAFT_BYTES = 1 << 20;

export function draftFits(text: string): boolean {
  return new TextEncoder().encode(text).byteLength <= MAX_DRAFT_BYTES;
}

/** Drop trailing `\n` characters, linearly (no backtracking regex). Exported so the Composer's
 * own pre-send trim, which this store's comparisons must match, uses this one function. */
export function trimTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 10) end -= 1;
  return text.slice(0, end);
}

/** No answer came, so the request may have been carried out. */
function noAnswer(error: unknown): boolean {
  return (
    error instanceof DurableApiError &&
    error.status === 0 &&
    (error.code === "timeout" || error.code === "network_error")
  );
}

/** The accepted clear's own failure is worth one retry: a lost response after a committed
 * write, or a transient service refusal. Never a conflict or any other 4xx. */
function retryableClearFailure(error: unknown): boolean {
  return noAnswer(error) || (error instanceof DurableApiError && error.status === 503);
}

function unchanged(
  record: RecordState,
  text = record.text,
  attachments = record.attachments,
  parts = record.parts,
): boolean {
  return (
    record.savedText === text &&
    sameAttachments(record.savedAttachments, attachments) &&
    sameParts(record.savedParts, parts)
  );
}

function copyAttachments(attachments: readonly Attachment[]): readonly Attachment[] {
  return attachments.map((attachment) => ({ ...attachment }));
}

function copyParts(parts: readonly VaultExcerptPart[]): readonly VaultExcerptPart[] {
  return parts.map((part) => ({ ...part }));
}

function codeOf(error: unknown): string {
  return error instanceof DurableApiError ? error.code : "unavailable";
}

/** A refusal to dispatch, never a failure to save: the actor would not admit the send. */
function dispatchRefusalCode(error: unknown): DispatchRefusalCode | null {
  if (!(error instanceof DurableApiError)) return null;
  const { code } = error;
  if (
    code === "turn_running" ||
    code === "stale_generation" ||
    code === "closed" ||
    code === "unsupported_attachment" ||
    code === "attachment_unavailable" ||
    code === "capacity"
  )
    return code;
  return null;
}

function ambiguous(error: unknown): boolean {
  return (
    !(error instanceof DurableApiError) ||
    error.status === 0 ||
    error.status >= 500 ||
    error.status === 408
  );
}

function savedPending(storage: EditorStoreOptions["storage"], key: string): CommandInput | null {
  try {
    const raw = storage?.getItem(`${PENDING_PREFIX}${key}`);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const input = value as Partial<CommandInput>;
    if (
      typeof input.command_id !== "string" ||
      typeof input.session_id !== "string" ||
      typeof input.generation !== "string" ||
      !Number.isSafeInteger(input.draft_revision) ||
      input.draft_revision === undefined ||
      input.draft_revision < 1 ||
      input.session_id !== key
    )
      return null;
    return input as CommandInput;
  } catch {
    return null;
  }
}

/** No prompt text enters browser storage; only an uncertain command's immutable identifiers do. */
function rememberPending(
  storage: EditorStoreOptions["storage"],
  key: string,
  input: CommandInput | null,
): void {
  try {
    if (input) storage?.setItem(`${PENDING_PREFIX}${key}`, JSON.stringify(input));
    else storage?.removeItem(`${PENDING_PREFIX}${key}`);
  } catch {
    // The live buffer and command ID remain in memory. Receipt listing can recover after reload.
  }
}

export function createEditorStore(api: DurableApi, options: EditorStoreOptions = {}): EditorStore {
  let defaultStorage: EditorStoreOptions["storage"] = null;
  try {
    if (typeof window !== "undefined") defaultStorage = window.sessionStorage;
  } catch {
    // Storage refusal must not prevent an in-memory editor from opening.
  }
  const storage = options.storage === undefined ? defaultStorage : options.storage;
  const delay = options.saveDelayMs ?? 400;
  const records = new Map<string, RecordState>();
  // Retry the same accepted intent in this window. Context never enters browser storage.
  const pendingContexts = new WeakMap<CommandInput, ChatContinuation>();
  /** The stored revision of each record dropped to make room, oldest first and at most
   * `MAX_EDITORS` of them, until `entry` brings that key back. */
  const evicted = new Map<string, { revision: number; savedAt: string | null }>();
  const tails = new Map<string, Promise<void>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const loading = new Map<string, Promise<void>>();
  const flushing = new Map<string, Promise<Draft | null>>();
  const reviewing = new Map<string, Promise<Draft | null>>();
  const reconciling = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();
  let snapshot: EditorSnapshot = { selectedKey: null, editors: {} };

  function publish(record?: RecordState, selectedKey = snapshot.selectedKey): void {
    snapshot = {
      selectedKey,
      editors: record ? { ...snapshot.editors, [record.key]: { ...record } } : snapshot.editors,
    };
    for (const listener of [...listeners]) listener();
  }

  /** Nothing in the record is unsaved, in flight or waiting on the user: dropping it loses only
   * what a later `entry` rebuilds from the stored draft. */
  function quiet(record: RecordState): boolean {
    const { key } = record;
    return (
      record.loaded &&
      record.status === "saved" &&
      record.text === "" &&
      record.attachments.length === 0 &&
      record.parts.length === 0 &&
      unchanged(record) &&
      !record.submitting &&
      !record.pendingCommand &&
      !record.acceptedUncleared &&
      record.conflictRevision === null &&
      !record.conflictDraft &&
      !record.backupKey &&
      !record.error &&
      !tails.has(key) &&
      !loading.has(key) &&
      !flushing.has(key) &&
      !reviewing.has(key) &&
      !reconciling.has(key) &&
      !timers.has(key)
    );
  }

  /** Prefer the oldest empty editor. If all idle editors have receipts, the oldest
   * one can go too. Send history keeps the receipt and `quiet` excludes unfinished work. */
  function idleKey(): string | undefined {
    let withReceipt: string | undefined;
    for (const [key, record] of records) {
      if (key === snapshot.selectedKey || !quiet(record)) continue;
      if (!record.lastReceipt) return key;
      withReceipt ??= key;
    }
    return withReceipt;
  }

  /** Forgets a record and its snapshot entry; the caller publishes. */
  function drop(key: string): void {
    records.delete(key);
    const editors = { ...snapshot.editors };
    delete editors[key];
    snapshot = {
      selectedKey: snapshot.selectedKey === key ? null : snapshot.selectedKey,
      editors,
    };
  }

  function entry(key: string): RecordState {
    const found = records.get(key);
    if (found) {
      records.delete(key);
      records.set(key, found);
      return found;
    }
    // The memo is read before eviction, which may add to it (and drop its oldest entry).
    const evictedAt = evicted.get(key);
    evicted.delete(key);
    if (records.size >= MAX_EDITORS) {
      const idle = idleKey();
      if (idle === undefined) throw new Error("editor_capacity");
      const gone = records.get(idle) as RecordState;
      evicted.delete(idle);
      evicted.set(idle, { revision: gone.revision, savedAt: gone.savedAt });
      if (evicted.size > MAX_EDITORS) evicted.delete(evicted.keys().next().value as string);
      drop(idle);
    }
    const pendingCommand = savedPending(storage, key);
    const made: RecordState = {
      key,
      text: "",
      attachments: [],
      selectionStart: 0,
      selectionEnd: 0,
      // An evicted key comes back as the clean loaded record it was, so a pane that still shows
      // it can type and save: the save's revision check finds another window's change.
      revision: evictedAt?.revision ?? 0,
      savedAt: evictedAt?.savedAt ?? null,
      status: evictedAt ? "saved" : "loading",
      conflictRevision: null,
      conflictDraft: null,
      error: null,
      pendingCommand,
      lastReceipt: null,
      acceptedUncleared: false,
      backupKey: null,
      submitting: false,
      dispatchRefusal: null,
      loaded: evictedAt !== undefined,
      serial: 0,
      savedText: "",
      savedAttachments: [],
      parts: [],
      savedParts: [],
      unheard: [],
      pendingSerial: null,
      backupRevision: 0,
    };
    records.set(key, made);
    publish(made);
    return made;
  }

  function queue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.then(
      () => {},
      () => {},
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return result;
  }

  function cancelTimer(key: string): void {
    const timer = timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(key);
  }

  function schedule(record: RecordState): void {
    if (!record.loaded || record.conflictRevision !== null || record.pendingCommand) return;
    cancelTimer(record.key);
    timers.set(
      record.key,
      setTimeout(() => {
        timers.delete(record.key);
        void flush(record.key);
      }, delay),
    );
  }

  async function loadNow(record: RecordState): Promise<boolean> {
    if (record.loaded) return true;
    const startSerial = record.serial;
    const retry = record.status === "unavailable";
    record.status = "loading";
    publish(record);
    try {
      const draft = await api.getDraft(record.key);
      record.loaded = true;
      record.revision = draft.revision;
      record.savedAt = draft.saved_at;
      record.savedText = draft.text;
      record.savedAttachments = copyAttachments(draft.attachments ?? []);
      record.savedParts = copyParts(draft.parts ?? []);
      record.error = null;
      if (record.serial === 0 && startSerial === 0) {
        record.text = draft.text;
        record.attachments = copyAttachments(draft.attachments ?? []);
        record.selectionStart = draft.text.length;
        record.selectionEnd = draft.text.length;
        record.status = "saved";
      } else if (
        draft.revision > 0 &&
        !unchanged(record) &&
        // A clear from the preceding send can arrive after the next message was
        // typed during reload. There is nothing to overwrite in that case. The
        // next save still checks the exact revision read. The same goes for text typed after a
        // failed read.
        ((startSerial !== 0 && !retry) ||
          record.pendingCommand ||
          record.backupKey ||
          draft.text !== "" ||
          record.savedAttachments.length > 0 ||
          record.savedParts.length > 0)
      ) {
        // A response arriving after typing cannot replace it or silently overwrite another window.
        record.status = "conflict";
        record.conflictRevision = draft.revision;
      } else {
        record.status = "saving";
        schedule(record);
      }
      publish(record);
      return true;
    } catch (error) {
      record.status = "unavailable";
      record.error = codeOf(error);
      publish(record);
      return false;
    }
  }

  /** After a conflict one revision on: true when the service holds a save of this window whose
   * answer was lost, which then is what this record knows as stored. */
  async function adoptUnheard(record: RecordState, current: number | undefined): Promise<boolean> {
    if (!record.unheard.length || current !== record.revision + 1) return false;
    let draft: Draft;
    try {
      draft = await api.getDraft(record.key);
    } catch {
      return false;
    }
    const attachments = draft.attachments ?? [];
    const parts = draft.parts ?? [];
    const own = record.unheard.some(
      (sent) =>
        sent.text === draft.text &&
        sameAttachments(sent.attachments, attachments) &&
        sameParts(sent.parts, parts),
    );
    if (!own || draft.revision !== current) return false;
    record.revision = draft.revision;
    record.savedAt = draft.saved_at;
    record.savedText = draft.text;
    record.savedAttachments = copyAttachments(attachments);
    record.savedParts = copyParts(parts);
    record.unheard = [];
    return true;
  }

  async function saveNow(
    record: RecordState,
    text: string,
    attachments = copyAttachments(record.attachments),
    parts = copyParts(record.parts),
  ): Promise<Draft | null> {
    if (!(await loadNow(record))) return null;
    if (record.conflictRevision !== null) return null;
    // After a save with no answer the store may hold that text instead of this one.
    if (!record.unheard.length && unchanged(record, text, attachments, parts)) {
      record.status = unchanged(record) ? "saved" : "saving";
      publish(record);
      return {
        key: record.key,
        revision: record.revision,
        text,
        saved_at: record.savedAt,
        attachments,
        parts,
      };
    }
    record.status = "saving";
    record.error = null;
    publish(record);
    try {
      // Each save names only the lists it carries: the service reads an omitted `parts` as the
      // legacy save, which is also how a draft is told it has no excerpts any more.
      let draft: Draft;
      if (parts.length)
        draft = await api.saveDraft(record.key, record.revision, text, attachments, parts);
      else if (attachments.length)
        draft = await api.saveDraft(record.key, record.revision, text, attachments);
      else draft = await api.saveDraft(record.key, record.revision, text);
      record.revision = draft.revision;
      record.savedAt = draft.saved_at;
      record.savedText = text;
      record.savedAttachments = copyAttachments(attachments);
      record.savedParts = copyParts(parts);
      record.unheard = [];
      record.status = unchanged(record) ? "saved" : "saving";
      record.conflictRevision = null;
      record.conflictDraft = null;
      publish(record);
      if (!unchanged(record)) schedule(record);
      return draft;
    } catch (error) {
      if (noAnswer(error))
        record.unheard = [...record.unheard, { text, attachments, parts }].slice(-MAX_UNHEARD);
      else if (
        error instanceof DurableApiError &&
        error.code === "conflict" &&
        (await adoptUnheard(record, error.currentRevision))
      )
        return saveNow(record, text, attachments, parts);
      record.error = codeOf(error);
      // Only the draft route's own "conflict" code means another window won the CAS; any other
      // 409 read as one would blame a competing edit for a failure that was something else
      // (finalize()'s catch below makes the same check for the same reason).
      if (error instanceof DurableApiError && error.status === 409 && error.code === "conflict") {
        record.status = "conflict";
        record.conflictRevision = error.currentRevision ?? null;
        record.conflictDraft = null;
      } else record.status = "unavailable";
      publish(record);
      return null;
    }
  }

  function completePending(record: RecordState): void {
    record.pendingCommand = null;
    record.pendingSerial = null;
    record.acceptedUncleared = false;
    rememberPending(storage, record.key, null);
  }

  /** Text typed after the send was captured: once this chat's own draft holds it, its backup
   * would only fill the vault's draft limit. */
  async function keepNewerText(record: RecordState): Promise<void> {
    if (!(await saveNow(record, record.text))) {
      record.acceptedUncleared = true;
      return;
    }
    completePending(record);
    // `schedule` does nothing while a send is pending, so a key typed during that save waits here.
    if (!unchanged(record)) schedule(record);
    const { backupKey } = record;
    if (!backupKey) return;
    record.backupKey = null;
    // When this fails, the spare copy only stays stored.
    void api.clearDraft(backupKey, record.backupRevision).catch(() => {});
  }

  async function finalize(record: RecordState, receipt: CommandReceipt): Promise<void> {
    const acceptedSerial = record.pendingSerial;
    const input = record.pendingCommand;
    record.lastReceipt = receipt;
    record.submitting = false;
    if (!input) return;
    // After reload the old change serial is gone. A newer empty tombstone proves a prior clear;
    // otherwise keep the ID until the user reviews the retained submission.
    if (acceptedSerial === null) {
      if (record.backupKey && !unchanged(record)) {
        await keepNewerText(record);
      } else if (
        record.loaded &&
        record.revision > input.draft_revision &&
        record.text === "" &&
        record.attachments.length === 0
      ) {
        completePending(record);
      } else {
        record.acceptedUncleared = true;
        record.status = "unavailable";
        record.error = "accepted_review";
      }
      publish(record);
      return;
    }
    if (record.serial !== acceptedSerial) {
      await keepNewerText(record);
      publish(record);
      return;
    }
    record.status = "saving";
    record.error = null;
    publish(record);
    try {
      // Keep the visible buffer until the clear tombstone commits. Its CAS revision is exactly
      // the submitted revision, and the queue excludes any earlier autosave completing later.
      let cleared: Draft;
      try {
        cleared = await api.clearDraft(record.key, record.revision);
      } catch (error) {
        if (!retryableClearFailure(error)) throw error;
        if (noAnswer(error)) clearUnheard(record);
        // Replay-safe: the draft route echoes an `expected + 1` save with the same (empty) text.
        cleared = await api.clearDraft(record.key, record.revision);
      }
      record.unheard = [];
      record.revision = cleared.revision;
      record.savedAt = cleared.saved_at;
      record.savedText = "";
      record.savedAttachments = [];
      record.savedParts = [];
      record.parts = [];
      record.conflictRevision = null;
      record.conflictDraft = null;
      if (record.serial === acceptedSerial) {
        cancelTimer(record.key);
        record.serial += 1;
        record.text = "";
        record.attachments = [];
        record.selectionStart = 0;
        record.selectionEnd = 0;
        record.status = "saved";
      } else {
        record.status = "saving";
      }
      if (record.text !== "" || record.attachments.length > 0) await keepNewerText(record);
      else {
        completePending(record);
        record.status = "saved";
      }
      publish(record);
    } catch (error) {
      record.acceptedUncleared = true;
      record.error = codeOf(error);
      if (noAnswer(error)) clearUnheard(record);
      // Same reason as saveNow's catch above: only "conflict" means a lost CAS, so any other
      // 409 here must not be read as another window editing the draft.
      if (error instanceof DurableApiError && error.status === 409 && error.code === "conflict") {
        record.status = "conflict";
        record.conflictRevision = error.currentRevision ?? null;
        record.conflictDraft = null;
      } else record.status = "unavailable";
      publish(record);
    }
  }

  /** A clear is a save of nothing: with its answer lost, it may be what the service holds. */
  function clearUnheard(record: RecordState): void {
    record.unheard = [...record.unheard, { text: "", attachments: [], parts: [] }].slice(
      -MAX_UNHEARD,
    );
  }

  async function recoverNow(record: RecordState): Promise<CommandReceipt | null> {
    const input = record.pendingCommand;
    if (!input) return null;
    try {
      const receipt = await api.getCommand(input.command_id);
      if (
        receipt.session_id !== input.session_id ||
        receipt.generation !== input.generation ||
        receipt.draft_revision !== input.draft_revision
      ) {
        record.status = "unavailable";
        record.error = "invalid_receipt";
        publish(record);
        return null;
      }
      if (record.lastReceipt) {
        record.lastReceipt = receipt;
        publish(record);
      } else await finalize(record, receipt);
      return receipt;
    } catch (error) {
      record.status = "unavailable";
      record.error =
        error instanceof DurableApiError && error.status === 404
          ? "receipt_pending"
          : codeOf(error);
      publish(record);
      return null;
    }
  }

  function bindPrior(record: RecordState, prior: CommandReceipt): void {
    record.lastReceipt = prior;
    record.pendingCommand = {
      command_id: prior.command_id,
      session_id: prior.session_id,
      generation: prior.generation,
      draft_revision: prior.draft_revision,
    };
    record.pendingSerial = null;
    record.acceptedUncleared = true;
    record.submitting = false;
    record.status = "unavailable";
    record.error = "accepted_review";
    rememberPending(storage, record.key, record.pendingCommand);
    publish(record);
  }

  async function postNow(
    record: RecordState,
    input: CommandInput,
    keptReceipt: CommandReceipt | null = null,
    continuation?: ChatContinuation,
  ): Promise<CommandReceipt | null> {
    try {
      const receipt = await (continuation
        ? api.submitCommand(input, continuation)
        : api.submitCommand(input));
      await finalize(record, receipt);
      return receipt;
    } catch (error) {
      // Even a failed response may have followed a commit. Inspect this exact ID before deciding.
      const recovered = await recoverNow(record);
      if (recovered) return recovered;
      if (error instanceof DurableApiError && error.code === "draft_already_submitted") {
        try {
          const prior = await api.getDraftCommand(record.key, input.draft_revision);
          if (prior) {
            bindPrior(record, prior);
            return null;
          }
        } catch (lookupError) {
          record.error = codeOf(lookupError);
        }
      }
      if (!ambiguous(error)) {
        record.pendingCommand = null;
        record.pendingSerial = null;
        rememberPending(storage, record.key, null);
        if (keptReceipt) record.lastReceipt = keptReceipt;
      }
      record.submitting = false;
      // A refusal to dispatch is not a failure to save -- but only when the store still holds
      // exactly what is on screen. retryPending() re-sends an old draft revision with no save of
      // its own, so a refusal there must never claim today's buffer was saved.
      const refusal = unchanged(record) ? dispatchRefusalCode(error) : null;
      record.status = refusal ? "saved" : "unavailable";
      record.dispatchRefusal = refusal;
      record.error = codeOf(error);
      // Another window changed or sent the draft since this one read it: nothing here saves a
      // text that did not change, so only the review of the saved draft leads on.
      if (error instanceof DurableApiError && error.code === "draft_conflict") {
        record.status = "conflict";
        record.conflictRevision = record.revision;
        record.conflictDraft = null;
      }
      publish(record);
      return null;
    }
  }

  function flush(key: string): Promise<Draft | null> {
    const record = entry(key);
    cancelTimer(key);
    const existing = flushing.get(key);
    if (existing) return existing;
    const result = queue(key, () =>
      record.pendingCommand ? Promise.resolve(null) : saveNow(record, record.text),
    );
    flushing.set(key, result);
    void result.finally(() => {
      if (flushing.get(key) === result) flushing.delete(key);
    });
    return result;
  }

  async function backUpNewerText(
    record: RecordState,
    submittedText: string,
    attachments: readonly Attachment[],
  ): Promise<boolean> {
    if (
      (record.text === submittedText || trimTrailingNewlines(record.text) === submittedText) &&
      sameAttachments(record.attachments, attachments)
    )
      return true;
    const backupKey = crypto.randomUUID();
    let revision = 0;
    // Captured text can be old by the time the browser finishes opening the target session.
    // Preserve the newer editor in another encrypted draft before writing the captured
    // submission over this key.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = record.text;
      const currentAttachments = copyAttachments(record.attachments);
      try {
        const backup = currentAttachments.length
          ? await api.saveDraft(backupKey, revision, current, currentAttachments)
          : await api.saveDraft(backupKey, revision, current);
        revision = backup.revision;
        record.backupKey = backupKey;
        record.backupRevision = revision;
        publish(record);
      } catch (error) {
        record.status = "unavailable";
        record.error = codeOf(error);
        publish(record);
        return false;
      }
      if (record.text === current && sameAttachments(record.attachments, currentAttachments))
        return true;
    }
    record.status = "unavailable";
    record.error = "editing_during_submit";
    publish(record);
    return false;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(key) {
      entry(key);
      if (snapshot.selectedKey !== key) publish(undefined, key);
      void this.ensure(key);
    },
    ensure(key) {
      const record = entry(key);
      if (record.loaded) return Promise.resolve();
      const existing = loading.get(key);
      if (existing) return existing;
      const promise = queue(key, async () => {
        await loadNow(record);
      });
      loading.set(key, promise);
      void promise.finally(() => {
        if (loading.get(key) === promise) loading.delete(key);
      });
      return promise;
    },
    edit(key, text, selectionStart = text.length, selectionEnd = selectionStart) {
      const record = entry(key);
      if (
        record.text === text &&
        record.selectionStart === selectionStart &&
        record.selectionEnd === selectionEnd
      )
        return;
      if (record.text !== text) {
        record.serial += 1;
        // The refusal note describes the text it was raised for; newer typing makes it stale
        // before status even changes (e.g. while pendingCommand blocks autosave below).
        record.dispatchRefusal = null;
      }
      record.text = text;
      record.selectionStart = selectionStart;
      record.selectionEnd = selectionEnd;
      if (record.loaded && record.conflictRevision === null && !record.pendingCommand) {
        const stored = !record.unheard.length && unchanged(record);
        record.status = stored ? "saved" : "saving";
        if (!stored) schedule(record);
      }
      publish(record);
      if (!record.loaded) void this.ensure(key);
    },
    attach(key, attachments) {
      const record = entry(key);
      if (sameAttachments(record.attachments, attachments)) return;
      record.serial += 1;
      record.attachments = copyAttachments(attachments);
      record.dispatchRefusal = null;
      if (record.loaded && record.conflictRevision === null && !record.pendingCommand) {
        const stored = !record.unheard.length && unchanged(record);
        record.status = stored ? "saved" : "saving";
        if (!stored) schedule(record);
      }
      publish(record);
      if (!record.loaded) void this.ensure(key);
    },
    setSelection(key, start, end) {
      const record = entry(key);
      if (record.selectionStart === start && record.selectionEnd === end) return;
      record.selectionStart = start;
      record.selectionEnd = end;
      publish(record);
    },
    flush,
    submit(
      key,
      generation,
      submittedText,
      submittedAttachments,
      submittedParts,
      admit,
      sendOptions,
    ) {
      const record = entry(key);
      if (record.submitting || record.pendingCommand || record.conflictRevision !== null)
        return Promise.resolve(null);
      const text = submittedText ?? record.text;
      const attachments = copyAttachments(submittedAttachments ?? record.attachments);
      const parts = copyParts(submittedParts ?? record.parts);
      // An excerpt alone is not a turn, exactly as the service reads sendability.
      if (!text.trim() && attachments.length === 0) return Promise.resolve(null);
      // The store holds what it is about to save: the draft save below reads the excerpts from
      // here, and the autosave that follows the send does not see them as a change and re-save
      // the draft without them.
      record.parts = parts;
      record.submitting = true;
      cancelTimer(key);
      publish(record);
      return queue(key, async () => {
        if (!(await loadNow(record))) {
          record.submitting = false;
          publish(record);
          return null;
        }
        if (record.conflictRevision !== null) {
          record.submitting = false;
          publish(record);
          return null;
        }
        if (!(await backUpNewerText(record, text, attachments))) {
          record.submitting = false;
          publish(record);
          return null;
        }
        const draft = await saveNow(record, text, attachments);
        if (!draft || draft.revision < 1) {
          record.submitting = false;
          publish(record);
          return null;
        }
        // No lookup first: the server refuses a revision it already took, and postNow then binds
        // the send that took it. Asking before every send cost each of them a round trip.
        const input: CommandInput = {
          ...(sendOptions?.continuation ? { continued: true as const } : {}),
          command_id: crypto.randomUUID(),
          session_id: key,
          generation,
          draft_revision: draft.revision,
        };
        const keptReceipt = sendOptions?.keepReceipt ? record.lastReceipt : null;
        record.lastReceipt = null;
        record.acceptedUncleared = false;
        record.dispatchRefusal = null;
        record.pendingCommand = input;
        if (sendOptions?.continuation) pendingContexts.set(input, sendOptions.continuation);
        // A programmatic send must preserve any different text the user typed.
        record.pendingSerial =
          (record.text === text || trimTrailingNewlines(record.text) === text) &&
          sameAttachments(record.attachments, attachments)
            ? record.serial
            : NEWER_TEXT;
        rememberPending(storage, key, input);
        publish(record);
        // Publication listeners can synchronously change workspace, membership or Stop. This
        // check follows every preparation await and publication, with no await before POST.
        if (admit && !admit()) {
          completePending(record);
          record.submitting = false;
          if (keptReceipt) record.lastReceipt = keptReceipt;
          record.status = unchanged(record) ? "saved" : "saving";
          publish(record);
          if (!unchanged(record)) schedule(record);
          return null;
        }
        return postNow(record, input, keptReceipt, sendOptions?.continuation);
      });
    },
    recoverPending(key) {
      const record = entry(key);
      return queue(key, () => recoverNow(record));
    },
    retryPending(key) {
      const record = entry(key);
      if (!record.pendingCommand || record.submitting || record.lastReceipt)
        return Promise.resolve(null);
      const input = record.pendingCommand;
      record.submitting = true;
      publish(record);
      return queue(key, () => postNow(record, input, null, pendingContexts.get(input)));
    },
    releaseAccepted(key) {
      const record = entry(key);
      if (!record.lastReceipt || !record.acceptedUncleared || record.submitting) return;
      completePending(record);
      record.error = null;
      if (record.conflictRevision !== null) {
        record.status = "conflict";
        publish(record);
        return;
      }
      record.status = unchanged(record) ? "saved" : "saving";
      publish(record);
      if (!unchanged(record)) schedule(record);
    },
    renew(key) {
      const record = entry(key);
      cancelTimer(key);
      return queue(key, async () => {
        const earlier = record.pendingCommand?.command_id;
        if (earlier) {
          const receipt = await api.getCommand(earlier).catch((error) => {
            if (error instanceof DurableApiError && error.status === 404) return null;
            throw error;
          });
          if (receipt?.state === "accepted" || receipt?.state === "dispatching") return false;
          completePending(record);
        }
        let draft = await api.getDraft(key);
        // The server takes each revision once, so the next message never shares one with old words.
        if (draft.text || draft.attachments?.length || draft.parts?.length)
          draft = await api.clearDraft(key, draft.revision);
        Object.assign(record, {
          loaded: true,
          serial: record.serial + 1,
          revision: draft.revision,
          savedAt: draft.saved_at,
          text: "",
          attachments: [],
          parts: [],
          savedText: "",
          savedAttachments: [],
          savedParts: [],
          selectionStart: 0,
          selectionEnd: 0,
          status: "saved",
          error: null,
          conflictRevision: null,
          conflictDraft: null,
          lastReceipt: null,
          acceptedUncleared: false,
          dispatchRefusal: null,
        } satisfies Partial<RecordState>);
        publish(record);
        return true;
      });
    },
    releaseCompleted(key, expectedCommandId) {
      const record = records.get(key);
      if (!record || record.lastReceipt?.command_id !== expectedCommandId || !quiet(record))
        return false;
      drop(key);
      publish();
      return true;
    },
    capacityAvailable(key) {
      return records.has(key) || records.size < MAX_EDITORS || idleKey() !== undefined;
    },
    rereadStored() {
      evicted.clear();
      const stored = [...records.values()].filter(
        (record) =>
          record.loaded &&
          unchanged(record) &&
          !record.submitting &&
          !record.pendingCommand &&
          record.conflictRevision === null,
      );
      // Emptied before the reads: a key typed meanwhile must not store the deleted text again.
      for (const record of stored) {
        record.loaded = false;
        record.serial = 0;
        record.text = "";
        record.attachments = [];
        record.selectionStart = 0;
        record.selectionEnd = 0;
        record.status = "loading";
        publish(record);
      }
      // One at a time, the chat on screen first: the service refuses a burst of reads.
      stored.sort(
        (a, b) => Number(b.key === snapshot.selectedKey) - Number(a.key === snapshot.selectedKey),
      );
      void (async () => {
        for (const record of stored) await this.ensure(record.key);
      })();
    },
    reviewConflict(key) {
      const record = entry(key);
      const existing = reviewing.get(key);
      if (existing) return existing;
      const result = queue(key, async () => {
        try {
          const server = await api.getDraft(key);
          record.conflictDraft = server;
          record.conflictRevision = server.revision;
          record.status = "conflict";
          record.error = null;
          publish(record);
          return server;
        } catch (error) {
          record.conflictDraft = null;
          record.status = "unavailable";
          record.error = codeOf(error);
          publish(record);
          return null;
        }
      });
      reviewing.set(key, result);
      void result.finally(() => {
        if (reviewing.get(key) === result) reviewing.delete(key);
      });
      return result;
    },
    keepLocal(key) {
      const record = entry(key);
      const existing = reconciling.get(key);
      if (existing) return existing;
      const result = queue(key, async () => {
        const server = record.conflictDraft;
        // An accepted send whose clearing met this conflict is settled: saving ends it.
        if (!server || (record.pendingCommand && !record.acceptedUncleared)) return;
        if (record.pendingCommand) completePending(record);
        record.loaded = true;
        record.revision = server.revision;
        record.savedText = server.text;
        record.savedAttachments = copyAttachments(server.attachments ?? []);
        record.savedParts = copyParts(server.parts ?? []);
        record.savedAt = server.saved_at;
        record.error = null;
        record.conflictRevision = null;
        record.conflictDraft = null;
        record.status = "saving";
        publish(record);
        await saveNow(record, record.text);
      });
      reconciling.set(key, result);
      void result.finally(() => {
        if (reconciling.get(key) === result) reconciling.delete(key);
      });
      return result;
    },
  };
}
