import type { ProfileSessionIdentity } from "../../clients/profiles/profileLaunchApi";
import type { Identity } from "./identity";

/** `identity` as a profile session shows it: the profile's name for the assistant, and its chip.
 * `botProfileId`, when given, is a Bot's chat: `profile.botProfileId` then carries the Bot's
 * assigned or drawn hue (botHues.ts) to Face/BotAvatar. */
export function boundIdentity(
  identity: Identity,
  binding: ProfileSessionIdentity,
  botProfileId?: string,
): Identity {
  return {
    ...identity,
    assistantName: binding.name,
    profile: {
      name: binding.name,
      avatarId: binding.avatar_asset_id,
      accent: binding.accent,
      shape: binding.shape,
      revision: binding.profile_revision,
      ...(botProfileId !== undefined ? { botProfileId } : {}),
    },
  };
}

export interface BoundIdentityCache {
  get(
    id: string,
    identity: Identity,
    binding: ProfileSessionIdentity,
    botProfileId: string | undefined,
  ): Identity;
}

/** Keeps one bound identity object per chat id, so a pane's `IdentityContext` value keeps its
 * object identity across App renders (every streamed token) until the app identity, the chat's
 * binding or its Bot profile id changes. Entries are not pruned: a chat's binding is never
 * removed, so there is at most one entry per bound chat. */
export function createBoundIdentityCache(): BoundIdentityCache {
  const entries = new Map<
    string,
    {
      identity: Identity;
      binding: ProfileSessionIdentity;
      botProfileId: string | undefined;
      value: Identity;
    }
  >();
  return {
    get(id, identity, binding, botProfileId) {
      const hit = entries.get(id);
      if (
        hit !== undefined &&
        hit.identity === identity &&
        hit.binding === binding &&
        hit.botProfileId === botProfileId
      ) {
        return hit.value;
      }
      const value = boundIdentity(identity, binding, botProfileId);
      entries.set(id, { identity, binding, botProfileId, value });
      return value;
    },
  };
}
