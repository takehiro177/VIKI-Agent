import type { ReactNode } from "react";
import { t } from "../../i18n/t";
import type { OverviewNote, VaultEntry } from "../../state/vaultApi";
import { NoteCard, type NoteCardKind } from "./NoteCard";

export interface RelatedLink {
  target: string;
  state: string;
  candidates: string[];
}

export interface RelatedBacklink {
  source: string;
}

/** A picture or another file a note embeds or links. The index holds notes only, so every one of
 * these reads "missing"; a title such as `Plan v0.3.0` or `Node.js` is still a note. */
const FILE_TARGET = new RegExp(
  `\\.(${[
    "png|jpe?g|gif|webp|svg|bmp|avif|heic|tiff?|mp3|m4a|wav|ogg|flac|mp4|mov|webm",
    "pdf|epub|docx?|pptx?|xlsx?|csv|tsv|txt|rtf|log|zip|canvas|base|html?|xml|json|ya?ml|toml|ini",
    "py|ipynb|[cm]js|jsx|tsx?|css|sh|ps1|bat|sql|tex",
  ].join("|")})$`,
  "i",
);

export function RelatedNotes({
  links,
  partial = false,
  backlinks,
  backlinkPhase,
  backlinkStatus,
  listing,
  overview,
  onOpen,
}: {
  links: readonly RelatedLink[];
  /** The listing the links were resolved against stopped early, so a missing note may exist. */
  partial?: boolean;
  backlinks: readonly RelatedBacklink[];
  backlinkPhase: "loading" | "ready" | "partial" | "error";
  backlinkStatus: ReactNode;
  listing: ReadonlyMap<string, Pick<VaultEntry, "title" | "modified">>;
  overview: ReadonlyMap<string, OverviewNote>;
  onOpen: (ref: string, kind: "link" | "backlink") => void;
}) {
  // A note linked in two ways, [[Home]] and [home](../Home.md), is one card.
  const linked = new Set(
    links.flatMap((link) =>
      link.state === "resolved" || link.state === "ambiguous" ? link.candidates : [],
    ),
  );
  const missing = links.filter(
    (link) => link.state === "missing" && !FILE_TARGET.test(link.target),
  );
  const openCard = (ref: string, kind: NoteCardKind) => {
    if (kind === "link" || kind === "backlink") onOpen(ref, kind);
  };
  const card = (ref: string, kind: "link" | "backlink") => {
    const listed = listing.get(ref);
    const metadata = overview.get(ref);
    return (
      <NoteCard
        noteRef={ref}
        {...(listed ? { listing: listed } : {})}
        {...(metadata ? { overview: metadata } : {})}
        variant="compact"
        kind={kind}
        onOpen={openCard}
      />
    );
  };

  return (
    <section aria-label={t("vault.reader.related")} className="vault-related">
      <h3>{t("vault.reader.related")}</h3>
      {linked.size + missing.length > 0 ? (
        <section aria-label="Links">
          <h4>{t("vault.reader.links")}</h4>
          <ul>
            {[...linked].map((ref) => (
              <li key={ref}>{card(ref, "link")}</li>
            ))}
            {missing.map((link) => (
              <li key={link.target} className="vault-related-missing">
                {`${link.target} (${partial ? "not found in the scanned notes" : "no note yet"})`}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="Backlinks">
        <h4>{t("vault.reader.backlinks")}</h4>
        {backlinkStatus}
        {backlinkPhase !== "loading" && backlinkPhase !== "error" && backlinks.length === 0 ? (
          <p>
            {backlinkPhase === "partial"
              ? "No backlinks found in the scanned results."
              : "No backlinks found."}
          </p>
        ) : null}
        {backlinks.length > 0 ? (
          <ul>
            {backlinks.map((link) => (
              <li key={link.source}>{card(link.source, "backlink")}</li>
            ))}
          </ul>
        ) : null}
      </section>
    </section>
  );
}
