// @vitest-environment node
import { describe, expect, it } from "vitest";
import { t } from "../i18n/t";
import {
  defaultView,
  explorerChoice,
  explorerViews,
  rememberChoice,
  type ViewInput,
} from "./explorerViews";

const none: ViewInput = { chat: false, project: false, vault: false, bot: false };
const all: ViewInput = { chat: true, project: true, vault: true, bot: true };

describe("explorerViews", () => {
  it("lists the four views in a fixed order", () => {
    expect(explorerViews(all).map((v) => v.id)).toEqual(["chat", "project", "vault", "bot"]);
    expect(explorerViews(all).map((v) => v.label)).toEqual([
      "This chat",
      "Project",
      "Vault",
      "Bot",
    ]);
  });

  it("gives each disabled view its reason and an enabled one none", () => {
    const views = explorerViews(none);
    expect(views.map((v) => v.reason)).toEqual([
      t("explorer.reason.chat"),
      t("explorer.reason.project"),
      t("explorer.reason.vault"),
      t("explorer.reason.bot"),
    ]);
    expect(views.every((v) => !v.enabled)).toBe(true);
    expect(explorerViews(all).every((v) => v.enabled && v.reason === null)).toBe(true);
  });
});

describe("defaultView", () => {
  it("prefers chat, then bot, then vault, then project", () => {
    expect(defaultView(all)).toBe("chat");
    expect(defaultView({ ...all, chat: false })).toBe("bot");
    expect(defaultView({ ...none, vault: true, project: true })).toBe("vault");
    expect(defaultView({ ...none, project: true })).toBe("project");
    expect(defaultView(none)).toBeNull();
  });
});

describe("explorerChoice and rememberChoice", () => {
  it("keeps a remembered view while it is enabled", () => {
    const memory = rememberChoice(new Map(), "c1", { view: "vault" });
    expect(explorerChoice(memory, "c1", all)).toEqual({ view: "vault", changedOnly: false });
  });

  it("falls back to the default when the remembered view is disabled", () => {
    const memory = rememberChoice(new Map(), "c1", { view: "vault" });
    expect(explorerChoice(memory, "c1", { ...all, vault: false }).view).toBe("chat");
  });

  it("remembers Changed only per chat and keeps two chats apart", () => {
    let memory = rememberChoice(new Map(), "c1", { changedOnly: true });
    memory = rememberChoice(memory, "c2", { view: "bot" });
    expect(explorerChoice(memory, "c1", all)).toEqual({ view: "chat", changedOnly: true });
    expect(explorerChoice(memory, "c2", all)).toEqual({ view: "bot", changedOnly: false });
    expect(explorerChoice(memory, "c3", all)).toEqual({ view: "chat", changedOnly: false });
  });

  it("merges patches and does not mutate the old map", () => {
    const first = rememberChoice(new Map(), "c1", { view: "bot" });
    const second = rememberChoice(first, "c1", { changedOnly: true });
    expect(first.get("c1")).toEqual({ view: "bot" });
    expect(second.get("c1")).toEqual({ view: "bot", changedOnly: true });
  });
});
