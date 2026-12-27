/** What a profile form holds after the profile changed elsewhere: the saved document with every part
 * typed here laid over it. Pure. */
import type { ProfileDocumentV1 } from "../../clients/profiles/profileApi";
import type { Key } from "../../i18n";

interface Part {
  label: Key;
  read(document: ProfileDocumentV1): unknown;
  /** `into` with this part of `from`. */
  take(into: ProfileDocumentV1, from: ProfileDocumentV1): ProfileDocumentV1;
}

function whole(name: keyof ProfileDocumentV1, label: Key): Part {
  return {
    label,
    read: (document) => document[name],
    take: (into, from) => ({ ...into, [name]: from[name] }),
  };
}

function field<Group extends "identity" | "runtime" | "tools">(
  group: Group,
  name: keyof ProfileDocumentV1[Group],
  label: Key,
): Part {
  return {
    label,
    read: (document) => document[group][name],
    take: (into, from) => ({ ...into, [group]: { ...into[group], [name]: from[group][name] } }),
  };
}

// Every part the form can change. The rest (format and provenance) is the saved profile's.
const PARTS: readonly Part[] = [
  field("identity", "name", "profiles.part.name"),
  field("identity", "purpose", "profiles.part.purpose"),
  field("identity", "avatar_asset_id", "profiles.part.picture"),
  field("identity", "accent", "profiles.part.accent"),
  field("identity", "shape", "profiles.part.shape"),
  whole("instructions", "profiles.instructions"),
  field("runtime", "provider", "profiles.runtime.runsOn"),
  field("runtime", "model", "profiles.model"),
  field("runtime", "effort", "profiles.field.effort"),
  field("runtime", "permission_mode", "profiles.field.permission"),
  whole("workspace", "profiles.field.vaults"),
  whole("context", "profiles.execution.context"),
  whole("native_assets", "profiles.execution.nativeAssets"),
  field("tools", "required", "profiles.execution.requiredTools"),
  field("tools", "denied", "profiles.execution.deniedTools"),
  field("tools", "mcp_configuration", "profiles.field.mcp"),
  whole("memory", "profiles.execution.memory"),
  whole("limits", "profiles.execution.limits"),
];

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `both` names the parts that were typed here and changed to something else in `saved`. */
export function typedOverSaved(
  baseline: ProfileDocumentV1,
  typed: ProfileDocumentV1,
  saved: ProfileDocumentV1,
): { document: ProfileDocumentV1; both: Key[] } {
  const mine = PARTS.filter((part) => !same(part.read(typed), part.read(baseline)));
  return {
    document: mine.reduce((into, part) => part.take(into, typed), saved),
    both: mine
      .filter(
        (part) =>
          !same(part.read(saved), part.read(baseline)) && !same(part.read(saved), part.read(typed)),
      )
      .map((part) => part.label),
  };
}
