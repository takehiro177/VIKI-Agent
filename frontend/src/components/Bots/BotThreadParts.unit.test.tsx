import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProfileIdentityV1 } from "../../clients/profiles/profileApi";
import { BotRecipient, BotTag, BotThreadStrip, botMention, type ThreadBot } from "./BotThreadParts";
import { BotHuesContext } from "./botHues";

afterEach(cleanup);

const identity = (name: string): ProfileIdentityV1 => ({
  name,
  purpose: "",
  avatar_asset_id: null,
  accent: "slate",
  shape: "rounded",
});

const bot = (key: string, name: string, profileId = key): ThreadBot => ({
  key,
  name,
  profileId,
  identity: identity(name),
});

it("tags a Bot with its hue attribute and shows its name as text", () => {
  const { container } = render(<BotTag bot={bot("p1", "Chief")} />);
  const tag = container.querySelector(".bot-tag");
  expect(tag?.getAttribute("data-bot-hue")).toBe("orange"); // the chief seat's fixed hue
  expect(container.querySelector(".bot-tag-name")?.textContent).toBe("Chief");
});

it("reads a stored hue from a BotHuesContext provider entry, for a non-seat Bot", () => {
  const { container } = render(
    <BotHuesContext.Provider value={{ hues: { p9: "pink" }, icons: {} }}>
      <BotTag bot={bot("k", "Nona", "p9")} />
    </BotHuesContext.Provider>,
  );
  expect(container.querySelector(".bot-tag")?.getAttribute("data-bot-hue")).toBe("pink");
});

it("lights only the working Bot's strip face, with a needs-you face only for its key", () => {
  const bots = [bot("a", "Alpha"), bot("b", "Beta"), bot("c", "Gamma")];
  const { container } = render(<BotThreadStrip bots={bots} lit="b" needsYou={new Set(["c"])} />);
  expect(container.querySelector(".bot-thread-strip")?.getAttribute("aria-hidden")).toBe("true");
  const faces = [...container.querySelectorAll(".bot-thread-strip-face")];
  expect(faces.map((face) => face.getAttribute("data-lit"))).toEqual(["false", "true", "false"]);
  expect(faces[1]?.querySelector(".bot-face")?.hasAttribute("data-state")).toBe(false);
  expect(faces[1]?.querySelector(".bot-face-dot")).toBeNull();
  expect(faces[2]?.querySelector(".bot-face")?.getAttribute("data-state")).toBe("needs_you");
  expect(faces[2]?.querySelector(".bot-face-dot")).not.toBeNull();
});

it("dims every strip face while no Bot works", () => {
  const { container } = render(
    <BotThreadStrip bots={[bot("a", "Alpha"), bot("b", "Beta")]} lit={null} needsYou={new Set()} />,
  );
  const faces = [...container.querySelectorAll(".bot-thread-strip-face")];
  expect(faces.map((face) => face.getAttribute("data-lit"))).toEqual(["false", "false"]);
});

it("resolves the longest complete name and keeps equal names ambiguous", () => {
  const dev = bot("dev", "Dev");
  const lead = bot("lead", "Dev Lead");
  const text = "@Dev Lead review this";
  expect(botMention(text, [dev, lead])).toMatchObject({ target: lead, body: "review this" });
  expect(botMention(text, [lead, dev, bot("other", "DEV LEAD")])).toMatchObject({
    incomplete: true,
    target: undefined,
    rest: "review this",
  });
});

it("matches unique, enabled names and leaves the message intact after the address", () => {
  const a = bot("a", "Code Review");
  const b = bot("b", "Beta");
  expect(botMention("@code review Check plans", [a, b])).toMatchObject({
    target: a,
    body: "Check plans",
  });
  expect(botMention("@Beta check", [a])).toMatchObject({ incomplete: true });
  expect(botMention("@Beta check", [b, bot("c", "Beta")])).toMatchObject({ incomplete: true });
  expect(botMention("name@example", [a, b]).matches).toEqual([]);
  expect(botMention("Please check @b", [a, b])).toMatchObject({
    matches: [b],
    rest: "Please check ",
  });
});

it.each([
  ["@Betaこのカードを確認して 急ぎです", "このカードを確認して 急ぎです"],
  ["@beta、確認して", "確認して"],
  ["@Beta: check this", "check this"],
])("ends a name where Japanese text or a mark begins: %s", (text, body) => {
  const b = bot("b", "Beta");
  expect(botMention(text, [b])).toMatchObject({ target: b, body, rest: body });
});

it("keeps the words after an unknown address written without a space", () => {
  expect(botMention("@Gammaこの件を確認して 急ぎ", [bot("b", "Beta")])).toMatchObject({
    incomplete: true,
    rest: "この件を確認して 急ぎ",
  });
  expect(botMention("@開発者 この件を確認して", [bot("b", "Beta")]).rest).toBe("この件を確認して");
  expect(botMention("@開発者に確認", [bot("b", "Beta")]).rest).toBe("開発者に確認");
  expect(botMention("@開発者に確認", [bot("d", "開発")])).toMatchObject({ target: undefined });
});

it("colours the recipient by the chosen Bot's hue and opens the chooser on click", () => {
  const onPick = vi.fn();
  const { container } = render(
    <BotHuesContext.Provider value={{ hues: { b: "amber" }, icons: {} }}>
      <BotRecipient bot={bot("b", "Beta")} disabled={false} onPick={onPick} />
    </BotHuesContext.Provider>,
  );
  expect(container.querySelector(".bot-recipient")?.getAttribute("data-bot-hue")).toBe("amber");
  fireEvent.click(screen.getByRole("button", { name: "To @Beta" }));
  expect(onPick).toHaveBeenCalledTimes(1);
});
