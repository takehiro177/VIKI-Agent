import type { ModelConnectionsApi, ModelConnectionsListing } from "./modelConnectionsApi";

// Display readers show the last listing this window saw at once; every read and write through the
// wrapped api keeps it current, and list() itself always asks the server (the Providers page
// writes with its revision).
const kept = new WeakMap<ModelConnectionsApi, ModelConnectionsListing>();

export function lastConnections(api: ModelConnectionsApi): ModelConnectionsListing | null {
  return kept.get(api) ?? null;
}

export function keepListings(api: ModelConnectionsApi): ModelConnectionsApi {
  // A slow read that began before a write cannot replace the write's newer listing.
  function keep(listing: ModelConnectionsListing): ModelConnectionsListing {
    const current = kept.get(wrapped);
    if (!current || listing.revision >= current.revision) kept.set(wrapped, listing);
    return listing;
  }
  const wrapped: ModelConnectionsApi = {
    ...api,
    list: async (signal) => keep(await api.list(signal)),
    save: async (revision, connection) => keep(await api.save(revision, connection)),
    remove: async (revision, id) => keep(await api.remove(revision, id)),
    updateKey: async (id, revision, key, signal) =>
      keep(await api.updateKey(id, revision, key, signal)),
  };
  return wrapped;
}
