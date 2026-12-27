/** Vault navigation. The three buttons retain their labels and order when counts are unknown. */
import type { ReactElement } from "react";
import type { VaultCounts } from "../../protocol";
import { RollingNumber } from "../Loading/RollingNumber";

export interface VaultTilesProps {
  counts: VaultCounts | null;
  additions?: readonly string[];
  onOpen?: (folder: string) => void;
}

const TILES: ReadonlyArray<{ key: keyof VaultCounts; label: string; folder: string }> = [
  { key: "knowledge", label: "knowledge", folder: "30-knowledge" },
  { key: "sources", label: "sources", folder: "40-sources" },
  { key: "inbox", label: "inbox", folder: "00-inbox" },
];

export function VaultTiles({ counts, additions = [], onOpen }: VaultTilesProps): ReactElement {
  return (
    <div className="tiles">
      {TILES.map(({ key, label, folder }) => {
        const added = additions.filter((ref) => ref.startsWith(`${folder}/`));
        const count = counts?.[key];
        const hot = key === "inbox" && count !== undefined && count > 0;
        return (
          <button
            key={key}
            type="button"
            className={hot ? "tile tile-hot" : "tile"}
            data-tile={key}
            title={added.length ? added.join("\n") : undefined}
            disabled={!onOpen}
            onClick={() => onOpen?.(folder)}
          >
            <div className={count === undefined ? "tile-n mono" : "tile-n mono roll-host"}>
              {count === undefined ? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">Count unavailable</span>
                </>
              ) : (
                <RollingNumber value={count} />
              )}
            </div>
            <div className="tile-l">{label}</div>
            {added.length > 0 && (
              <span className="tile-added mono">
                +{added.length}
                <span className="sr-only"> new in Git, touched in this chat</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
