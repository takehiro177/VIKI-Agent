import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AssetsApi, AssetsApiError } from "../../clients/media/assetsApi";
import { tn } from "../../i18n/t";
import type { ChatAgent } from "../../state/chatAgents";
import {
  type Attachment,
  type AttachmentLimits,
  type AttachmentSource,
  effectiveLimits,
  type FileRefusal,
  filePath,
  filePathHint,
  isDocument,
  MAX_DOCUMENT_BYTES,
  MAX_TEXT_INSERT_BYTES,
  sortFiles,
  type TurnAttachment,
} from "../../turnInput";
import { AttachmentPicker, AttachmentStrip, useAttachmentPicker } from "../Attachments/Attachments";
import type { KeepInVaultContext } from "../Attachments/KeepInVault";
import { Composer, type ComposerProps } from "./Composer";

export interface MediaComposerProps extends ComposerProps {
  api?: AssetsApi | undefined;
  textOnly?: boolean;
  destinationAgent?: ChatAgent;
  attachments: readonly Attachment[];
  onAttachments: (attachments: readonly Attachment[]) => void;
  destinationLabel: string;
  limits?: AttachmentLimits;
  /** Given only where a vault write is offered; it reaches the strip's keep control. */
  keepInVault?: KeepInVaultContext | undefined;
  /** Called as the box closes with files still on their way, with the line that says so. */
  onLeftBehind?: ((note: string) => void) | undefined;
}

const RESTORED_PREFIX = "restored-";

/** `unavailable` is set once the strip's own read of this restored attachment's local copy
 * has come back 410 (gone) or 404 (never here); see `onUnavailable` below. */
function restored(ref: Attachment, unavailable: boolean): TurnAttachment {
  return {
    localId: `${RESTORED_PREFIX}${ref.asset_id}`,
    file: new File([], ref.name, { type: ref.media_type }),
    name: ref.name,
    byteSize: ref.byte_size,
    mediaType: ref.media_type,
    status: unavailable ? "error" : "ready",
    progress: unavailable ? null : 100,
    asset: ref,
    error: unavailable ? "unavailable" : null,
    failure: null,
    source: ref.source,
    modified_at: ref.modified_at,
  };
}

function mergeRefs(primary: readonly Attachment[], extra: readonly Attachment[]): Attachment[] {
  const seen = new Set<string>();
  const result: Attachment[] = [];
  for (const item of [...primary, ...extra]) {
    if (seen.has(item.asset_id)) continue;
    seen.add(item.asset_id);
    result.push(item);
  }
  return result;
}

type SortReason =
  FileRefusal | "document_failed" | "not_utf8" | "text_only" | "text_limit" | "image_failed";

const CHECKING_LIMITS = "Checking the image limits…";

interface FileRefusalItem {
  id: number;
  name: string;
  reason: SortReason;
  documentCode?: string | undefined;
  attached?: boolean;
}

interface DocumentOfferItem {
  id: number;
  file: File;
  path: string;
}

interface EarlyImages {
  files: readonly File[];
  source: AttachmentSource;
}

/** One line of copy per file-sort refusal, so a refused file's name and its reason always travel
 * together. `{n}` is the effective per-image or per-turn MiB limit, or the effective attachment
 * count. */
function refusalMessage(
  item: FileRefusalItem,
  cap: { maxFileBytes: number; maxAttachments: number; maxTurnBytes: number },
): string {
  const { name } = item;
  if (item.attached) {
    if (
      item.reason === "text_too_large" ||
      item.reason === "file_too_large" ||
      item.reason === "turn_too_large" ||
      item.reason === "attachment_count"
    )
      return `"${name}" exceeds the limit. Added its path instead.`;
    if (item.reason === "document_failed" || item.reason === "not_utf8" || isDocument(name))
      return `Couldn't read text from "${name}". Added its path instead.`;
    return `Couldn't attach "${name}" as a picture. Added its path instead.`;
  }
  switch (item.reason) {
    case "invalid_name":
      return "Rename the file to remove line breaks or other control characters.";
    case "document_failed":
      if (item.documentCode === "overloaded" || item.documentCode === "intake_timeout")
        return `Couldn't read "${name}" right now. Wait a moment and try again.`;
      if (item.documentCode === "unauthorized")
        return `Couldn't read "${name}". Open VIKI Agent again, then retry.`;
      if (item.documentCode === "too_large") return `"${name}" is too large to read as a document.`;
      return `Could not read "${name}". Try a text export or a smaller document.`;
    case "not_utf8":
      return `"${name}" isn't UTF-8 text. Save it as UTF-8, then add it again.`;
    case "text_too_large":
      return `"${name}" is too large (${MAX_TEXT_INSERT_BYTES / 1024} KiB per text file). Paste the part you need.`;
    case "text_only":
      return `"${name}" is an image. This conversation accepts text only.`;
    case "text_limit":
      return `"${name}" would exceed the message limit. Choose a shorter excerpt.`;
    case "file_too_large":
      return `"${name}" is too large (${Math.floor(cap.maxFileBytes / 1_048_576)} MiB per image).`;
    case "attachment_count":
      return `"${name}" was not added (${cap.maxAttachments} attachments at most).`;
    case "turn_too_large":
      return `"${name}" was not added (${Math.floor(cap.maxTurnBytes / 1_048_576)} MiB per message).`;
    default:
      return isDocument(name)
        ? `"${name}" can't be read. Choose a PDF, DOCX or PPTX up to ${MAX_DOCUMENT_BYTES / 1_048_576} MiB.`
        : `"${name}" can't be attached. Choose a supported image or document, or paste its text.`;
  }
}

export function MediaComposer(props: MediaComposerProps): ReactElement {
  const { api, ...rest } = props;
  if (!api) return <Composer {...rest} />;
  return <MediaComposerWithApi {...rest} api={api} />;
}

function MediaComposerWithApi({
  api,
  textOnly = false,
  destinationAgent = "claude",
  attachments: persisted,
  onAttachments,
  destinationLabel,
  limits,
  keepInVault,
  onLeftBehind,
  ...props
}: MediaComposerProps & { api: AssetsApi }): ReactElement {
  const [answer, setCapabilities] = useState<
    (AttachmentLimits & { agent: ChatAgent; maxDimension: number }) | null
  >(null);
  const limitsOf = textOnly ? null : destinationAgent;
  const capabilities = answer?.agent === limitsOf ? answer : null;
  const [capabilityFailed, setCapabilityFailed] = useState(false);
  const [capabilityRead, setCapabilityRead] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `capabilityRead` asks for another read.
  useEffect(() => {
    const controller = new AbortController();
    setCapabilities(null);
    setCapabilityFailed(false);
    if (limitsOf && api.capabilities)
      void api
        .capabilities(limitsOf, controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) setCapabilities({ ...value, agent: limitsOf });
        })
        .catch(() => {
          if (!controller.signal.aborted) setCapabilityFailed(true);
        });
    return () => controller.abort();
  }, [api, limitsOf, capabilityRead]);
  const effective = limits ?? capabilities ?? undefined;
  const capabilitiesPending = Boolean(!textOnly && api.capabilities && !capabilities);
  const persistedRef = useRef(persisted);
  persistedRef.current = persisted;
  const delivered = useRef(new Set(persisted.map((item) => item.asset_id)));
  const [refusals, setRefusals] = useState<readonly FileRefusalItem[]>([]);
  const [documentOffers, setDocumentOffers] = useState<readonly DocumentOfferItem[]>([]);
  // Images that came before the limits did, which are read anew for each agent.
  const [early, setEarly] = useState<readonly EarlyImages[]>([]);
  const editorRef = useRef(props);
  editorRef.current = props;
  const documentDestination = useRef(props.editorKey);
  const documentGeneration = useRef(0);
  const documentInsertions = useRef(new WeakSet<DocumentOfferItem>());
  const removed = useRef(new WeakSet<DocumentOfferItem>());
  const [inserting, setInserting] = useState<ReadonlySet<number>>(new Set());
  const removeDocument = (offer: DocumentOfferItem) => {
    removed.current.add(offer);
    setDocumentOffers((current) => current.filter((item) => item.id !== offer.id));
  };
  if (documentDestination.current !== props.editorKey) {
    documentDestination.current = props.editorKey;
    documentGeneration.current += 1;
    setDocumentOffers([]);
    setInserting(new Set());
    setEarly([]);
  }
  useEffect(
    () => () => {
      documentGeneration.current += 1;
    },
    [],
  );
  // Leaving a chat closes this box, which stops its uploads and drops its document offers.
  const unfinished = useRef<readonly string[]>([]);
  const leftBehind = useRef(onLeftBehind);
  leftBehind.current = onLeftBehind;
  useEffect(
    () => () => {
      const names = unfinished.current;
      if (names.length)
        leftBehind.current?.(
          tn("shell.files_left", names.length, {
            names: names.map((name) => `“${name}”`).join(", "),
          }),
        );
    },
    [],
  );
  const nextItemId = useRef(0);
  const addRefusals = useCallback((items: readonly Omit<FileRefusalItem, "id">[]) => {
    if (!items.length) return;
    setRefusals((current) => [
      ...current,
      ...items.map((item) => ({ ...item, id: nextItemId.current++ })),
    ]);
  }, []);
  const append = useCallback(
    (name: string, text: string, separator: string) => {
      const editor = editorRef.current;
      const value = editor.value ?? "";
      const inserted = value + (value && !value.endsWith("\n") ? separator : "") + text;
      if (
        new TextEncoder().encode(inserted).byteLength > 1_048_576 ||
        inserted.length > (editor.maxLength ?? Number.POSITIVE_INFINITY)
      ) {
        addRefusals([{ name, reason: "text_limit" }]);
        return false;
      }
      // Two files can arrive before the controlled value rerenders.
      editorRef.current = { ...editor, value: inserted };
      editor.onEdit?.(inserted, inserted.length, inserted.length);
      return true;
    },
    [addRefusals],
  );

  const attach = useCallback(
    (file: File, path: string) =>
      append(file.name, `Attached file: "${path.replaceAll('"', '\\"')}"`, "\n"),
    [append],
  );

  const fallback = useCallback(
    (file: File, reason: SortReason, documentCode?: string) => {
      const path = reason === "invalid_name" ? "" : filePath(file);
      if (!path) {
        if (reason === "image_failed") return false;
        addRefusals([{ name: file.name, reason, documentCode }]);
        return false;
      }
      const explain =
        reason !== "unsupported_type" ||
        file.type.startsWith("image/") ||
        /\.(gif|heic|heif|bmp|tiff?|avif|svg)$/i.test(file.name) ||
        isDocument(file.name);
      if (attach(file, path) && explain) addRefusals([{ name: file.name, reason, attached: true }]);
      return true;
    },
    [addRefusals, attach],
  );

  const dismissRefusal = useCallback((id: number) => {
    setRefusals((current) => current.filter((item) => item.id !== id));
  }, []);
  // `addFiles` re-validates the whole batch against its own ref, which two batches handed to
  // `handleFiles` before either has rendered can already be ahead of the count `sortFiles` saw.
  // Remembering the batch just handed to it turns that single reason into one refusal line per
  // file, instead of letting the batch vanish with nothing shown.
  const lastPickerBatch = useRef<readonly File[]>([]);
  const onPickerReject = useCallback(
    (reason: string) => {
      for (const file of lastPickerBatch.current) fallback(file, reason as FileRefusal);
    },
    [fallback],
  );
  const [unavailableAssets, setUnavailableAssets] = useState<ReadonlySet<string>>(new Set());
  const onUnavailable = useCallback((localId: string) => {
    if (!localId.startsWith(RESTORED_PREFIX)) return;
    const assetId = localId.slice(RESTORED_PREFIX.length);
    setUnavailableAssets((current) =>
      current.has(assetId) ? current : new Set(current).add(assetId),
    );
  }, []);
  const onChange = useCallback(
    (items: readonly TurnAttachment[]) => {
      const ready = items.flatMap((item) =>
        item.status === "ready" && item.asset && !delivered.current.has(item.asset.asset_id)
          ? [{ ...item.asset, modified_at: item.modified_at, source: item.source }]
          : [],
      );
      if (!ready.length) return;
      for (const item of ready) delivered.current.add(item.asset_id);
      const next = mergeRefs(persistedRef.current, ready);
      persistedRef.current = next;
      onAttachments(next);
    },
    [onAttachments],
  );
  const picker = useAttachmentPicker({
    api,
    destinationId: props.editorKey ?? "new",
    ...(effective ? { limits: effective } : {}),
    existingAttachments: persisted,
    onChange,
    onReject: onPickerReject,
    onImageFallback(file, result) {
      if (typeof result === "string") {
        if (!["too_large", "decode_failed", "empty"].includes(result)) return false;
      } else if (
        !capabilities ||
        Math.max(result.width, result.height) <= capabilities.maxDimension
      ) {
        return false;
      }
      return fallback(file, "image_failed");
    },
  });
  // A delivered picker row hides itself from `allItems` for good (below), once its asset is in
  // `delivered`: the strip then shows it only through `persisted`. If `persisted` later drops
  // that asset (an accepted send cleared the draft, or Drafts was reset), the row still sits in the
  // picker's own list and still counts toward `addFiles`'s limit, refusing a batch the user
  // cannot see anywhere. Clearing it here, whenever `persisted` itself changes, keeps that count
  // matched to what the strip shows.
  const prevPersistedRef = useRef(persisted);
  if (prevPersistedRef.current !== persisted) {
    prevPersistedRef.current = persisted;
    const persistedIds = new Set(persisted.map((item) => item.asset_id));
    const orphaned = picker.attachments.filter(
      (item) =>
        item.asset &&
        delivered.current.has(item.asset.asset_id) &&
        !persistedIds.has(item.asset.asset_id),
    );
    if (orphaned.length)
      picker.clear(
        orphaned.map((item) => item.localId),
        false,
      );
  }
  const allItems = useMemo(() => {
    const persistedIds = new Set(persisted.map((item) => item.asset_id));
    return [
      ...persisted.map((item) => restored(item, unavailableAssets.has(item.asset_id))),
      ...picker.attachments.filter(
        (item) =>
          !item.asset ||
          (!persistedIds.has(item.asset.asset_id) && !delivered.current.has(item.asset.asset_id)),
      ),
    ];
  }, [persisted, picker.attachments, unavailableAssets]);
  unfinished.current = [
    ...picker.attachments
      .filter((item) => item.status === "queued" || item.status === "uploading")
      .map((item) => item.name),
    ...early.flatMap(({ files }) => files.map((file) => file.name)),
    ...documentOffers.map((offer) => offer.file.name),
  ];
  const pending = picker.attachments.some((item) => item.status !== "ready");
  const hasUnavailable = allItems.some((item) => item.error === "unavailable");
  const uploading = picker.attachments.some(
    (item) => item.status === "queued" || item.status === "uploading",
  );
  const hasFailed = picker.attachments.some((item) => item.status === "error") || hasUnavailable;
  const outsideLimits = Boolean(
    capabilities &&
      (persisted.length > (capabilities.maxAttachments ?? 10) ||
        persisted.reduce((sum, item) => sum + item.byte_size, 0) >
          (capabilities.maxTurnBytes ?? 0) ||
        persisted.some(
          (item) =>
            item.byte_size > (capabilities.maxFileBytes ?? 0) ||
            item.width > capabilities.maxDimension ||
            item.height > capabilities.maxDimension,
        )),
  );
  const remove = useCallback(
    (localId: string) => {
      if (localId.startsWith(RESTORED_PREFIX)) {
        const assetId = localId.slice(RESTORED_PREFIX.length);
        picker.clear(
          picker.attachments
            .filter((item) => item.asset?.asset_id === assetId)
            .map((item) => item.localId),
          false,
        );
        const next = persistedRef.current.filter((item) => item.asset_id !== assetId);
        persistedRef.current = next;
        onAttachments(next);
      } else {
        const removed = picker.attachments.find((item) => item.localId === localId)?.asset
          ?.asset_id;
        const remaining = picker.attachments
          .filter((item) => item.localId !== localId && item.status === "ready" && item.asset)
          .flatMap((item) =>
            item.asset
              ? [{ ...item.asset, modified_at: item.modified_at, source: item.source }]
              : [],
          );
        picker.remove(localId, false);
        onAttachments(
          mergeRefs(
            persisted.filter((item) => item.asset_id !== removed),
            remaining,
          ),
        );
      }
    },
    [onAttachments, persisted, picker],
  );
  const cap = effectiveLimits(effective);
  const handleFiles = useCallback(
    (files: readonly File[], source: AttachmentSource = "picker") => {
      const bytes = allItems.reduce((sum, item) => sum + item.byteSize, 0);
      const sorted = sortFiles(files, bytes, allItems.length, effective, Boolean(api.documentText));
      if (sorted.images.length && textOnly) {
        for (const file of sorted.images) fallback(file, "text_only");
      } else if (sorted.images.length && capabilitiesPending) {
        setEarly((current) => [...current, { files: sorted.images, source }]);
        if (capabilityFailed) {
          setCapabilityFailed(false);
          setCapabilityRead((read) => read + 1);
        }
      } else if (sorted.images.length) {
        lastPickerBatch.current = sorted.images;
        picker.addFiles(sorted.images, source);
      }
      if (sorted.documents.length)
        setDocumentOffers((current) => [
          ...current,
          ...sorted.documents.map((file) => ({
            id: nextItemId.current++,
            file,
            path: filePath(file),
          })),
        ]);
      for (const { file, reason } of sorted.refused) fallback(file, reason);
    },
    [
      capabilitiesPending,
      capabilityFailed,
      allItems,
      effective,
      picker,
      fallback,
      textOnly,
      api.documentText,
    ],
  );
  useEffect(() => {
    if (!early.length || (capabilitiesPending && !capabilityFailed)) return;
    setEarly([]);
    if (!capabilityFailed) for (const { files, source } of early) handleFiles(files, source);
  }, [early, capabilitiesPending, capabilityFailed, handleFiles]);
  const insertDocument = useCallback(
    async (offer: DocumentOfferItem) => {
      if (documentInsertions.current.has(offer)) return;
      documentInsertions.current.add(offer);
      setInserting((current) => new Set(current).add(offer.id));
      const owner = documentGeneration.current;
      let text: string;
      let failure: SortReason = "document_failed";
      try {
        if (isDocument(offer.file.name) && api.documentText) {
          text = await api.documentText(offer.file);
        } else {
          const bytes = await offer.file.arrayBuffer();
          // From here only the file's encoding can be at fault, unless it holds no text at all.
          failure = "not_utf8";
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (!text.trim()) failure = "document_failed";
        }
        if (!text.trim() || text.includes("\u0000")) throw new Error("No readable text");
      } catch (error) {
        if (owner !== documentGeneration.current || removed.current.has(offer)) return;
        setDocumentOffers((current) => current.filter((item) => item.id !== offer.id));
        fallback(offer.file, failure, error instanceof AssetsApiError ? error.code : undefined);
        return;
      } finally {
        if (owner === documentGeneration.current)
          setInserting((current) => {
            const next = new Set(current);
            next.delete(offer.id);
            return next;
          });
      }
      if (owner !== documentGeneration.current || removed.current.has(offer)) return;
      if (!append(offer.file.name, text, "\n\n")) {
        documentInsertions.current.delete(offer);
        return;
      }
      setDocumentOffers((current) => current.filter((item) => item.id !== offer.id));
    },
    [append, fallback, api],
  );
  const onSend = useCallback(
    async (text: string): Promise<boolean> => {
      const submitted = picker.attachments
        .filter((item) => item.status === "ready")
        .map((item) => item.localId);
      const result = await props.onSend(text);
      if (result) {
        picker.clear(submitted, false);
      }
      return result;
    },
    [picker, props.onSend],
  );
  const blockedReason = early.length
    ? CHECKING_LIMITS
    : uploading
      ? "Wait for the attachments to finish uploading."
      : inserting.size > 0
        ? "Reading document…"
        : hasFailed
          ? "Remove or retry the attachments that failed."
          : picker.attachments.some((item) => item.status === "cancelled")
            ? "Remove the attachments you cancelled."
            : outsideLimits
              ? "The attachments exceed the destination's limits."
              : props.blockedReason;
  return (
    <Composer
      {...props}
      attachmentControl={
        <AttachmentPicker
          onFiles={handleFiles}
          allFiles={Boolean(window.vikiFilePath)}
          documents={Boolean(api.documentText)}
          textOnly={textOnly}
          disabled={capabilitiesPending && !api.documentText}
        />
      }
      attachmentStrip={
        <section aria-label={destinationLabel}>
          {early.length ? <p role="status">{CHECKING_LIMITS}</p> : null}
          {capabilityFailed ? (
            <p role="status">Image attachments are unavailable. Add an image to try again.</p>
          ) : null}
          {allItems.length && capabilities ? (
            <p className="attachment-limits">
              Image limits: {capabilities.maxAttachments} /{" "}
              {Math.floor((capabilities.maxFileBytes ?? 0) / 1_048_576)} MiB each ·{" "}
              {Math.floor((capabilities.maxTurnBytes ?? 0) / 1_048_576)} MiB total ·{" "}
              {capabilities.maxDimension}px
            </p>
          ) : null}
          {outsideLimits ? (
            <p role="alert">
              These attachments exceed the destination's limits. Remove an image or choose a smaller
              one. {!window.vikiFilePath && filePathHint()}
            </p>
          ) : null}
          {allItems.length ? (
            <p className="attachment-destination">Send to: {destinationLabel}</p>
          ) : null}
          {documentOffers.length ? (
            <ul className="attachment-document-offers">
              {documentOffers.map((offer) => (
                <li key={offer.id}>
                  <p>{offer.file.name}</p>
                  {isDocument(offer.file.name) && (
                    <small>Text only. Check the excerpt before sending.</small>
                  )}
                  <button
                    type="button"
                    disabled={inserting.has(offer.id)}
                    onClick={() => void insertDocument(offer)}
                  >
                    {inserting.has(offer.id) ? "Reading…" : "Insert into message"}
                  </button>
                  {offer.path && (
                    <button
                      type="button"
                      disabled={inserting.has(offer.id)}
                      onClick={() => {
                        if (attach(offer.file, offer.path)) removeDocument(offer);
                      }}
                    >
                      Attach file
                    </button>
                  )}
                  <button type="button" onClick={() => removeDocument(offer)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {refusals.length ? (
            <ul role="alert" className="attachment-refusals">
              {refusals.map((item) => (
                <li key={item.id}>
                  {refusalMessage(item, cap)}{" "}
                  {!item.attached &&
                    item.reason !== "invalid_name" &&
                    item.reason !== "text_limit" &&
                    filePathHint()}{" "}
                  <button type="button" onClick={() => dismissRefusal(item.id)}>
                    Dismiss
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <AttachmentStrip
            api={api}
            attachments={allItems}
            onRemove={remove}
            onRetry={picker.retry}
            onCancel={picker.cancel}
            onUnavailable={onUnavailable}
            {...(keepInVault ? { keepInVault } : {})}
          />
        </section>
      }
      hasAttachments={allItems.length > 0}
      submitDisabled={
        props.submitDisabled ||
        early.length > 0 ||
        inserting.size > 0 ||
        pending ||
        outsideLimits ||
        hasUnavailable ||
        (allItems.length > 0 && capabilitiesPending)
      }
      blockedReason={blockedReason}
      onFiles={handleFiles}
      onSend={onSend}
    />
  );
}
