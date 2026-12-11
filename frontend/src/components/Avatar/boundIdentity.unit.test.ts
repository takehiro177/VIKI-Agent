import { describe, expect, it } from "vitest";
import type { ProfileSessionIdentity } from "../../clients/profiles/profileLaunchApi";
import { boundIdentity, createBoundIdentityCache } from "./boundIdentity";
import { DEFAULT_IDENTITY, type Identity } from "./identity";

const binding: ProfileSessionIdentity = {
  name: "Ada",
  avatar_asset_id: "a1",
  accent: "blue" as ProfileSessionIdentity["accent"],
  shape: "circle" as ProfileSessionIdentity["shape"],
  profile_revision: 3,
};

describe("boundIdentity", () => {
  it("boundIdentity puts the profile's name and chip data over the app identity", () => {
    const identity: Identity = { ...DEFAULT_IDENTITY, userAvatarId: "u1" };
    const bound = boundIdentity(identity, binding);
    expect(bound.assistantName).toBe("Ada");
    expect(bound.userAvatarId).toBe("u1");
    expect(bound.profile).toEqual({
      name: "Ada",
      avatarId: "a1",
      accent: binding.accent,
      shape: binding.shape,
      revision: 3,
    });
    expect(boundIdentity(identity, binding, "bot-1").profile?.botProfileId).toBe("bot-1");
  });

  it("the cache returns the same object while identity, binding and Bot profile id are unchanged", () => {
    const cache = createBoundIdentityCache();
    const first = cache.get("c1", DEFAULT_IDENTITY, binding, "bot-1");
    expect(cache.get("c1", DEFAULT_IDENTITY, binding, "bot-1")).toBe(first);
    expect(first).toEqual(boundIdentity(DEFAULT_IDENTITY, binding, "bot-1"));
  });

  it("a new binding object, another Bot profile id or a new app identity gives a new object", () => {
    const cache = createBoundIdentityCache();
    const first = cache.get("c1", DEFAULT_IDENTITY, binding, "bot-1");
    const second = cache.get("c1", DEFAULT_IDENTITY, { ...binding }, "bot-1");
    expect(second).not.toBe(first);
    const third = cache.get("c1", DEFAULT_IDENTITY, { ...binding }, "bot-2");
    expect(third).not.toBe(second);
    expect(third.profile?.botProfileId).toBe("bot-2");
    const other = { ...DEFAULT_IDENTITY };
    const fourth = cache.get("c1", other, { ...binding }, "bot-2");
    expect(fourth).not.toBe(third);
  });

  it("each chat id is cached on its own", () => {
    const cache = createBoundIdentityCache();
    const a = cache.get("c1", DEFAULT_IDENTITY, binding, undefined);
    const b = cache.get("c2", DEFAULT_IDENTITY, binding, undefined);
    expect(b).not.toBe(a);
    expect(cache.get("c1", DEFAULT_IDENTITY, binding, undefined)).toBe(a);
    expect(cache.get("c2", DEFAULT_IDENTITY, binding, undefined)).toBe(b);
  });
});
