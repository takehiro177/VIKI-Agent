/** HomeTab only places slots: the chat slot reorders Home, and without it the order is unchanged. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { HomeTab } from "./HomeTab";

afterEach(cleanup);

const slot = (id: string) => <i data-testid={id} />;
const order = (container: HTMLElement): string[] =>
  [...container.children].map((el) => el.getAttribute("data-testid") ?? el.className);

test("with a chat slot Home reads chat, agents, up next, between chats", () => {
  const { container } = render(
    <HomeTab
      chat={slot("chat")}
      agents={slot("agents")}
      upNext={slot("upNext")}
      betweenChats={slot("betweenChats")}
    />,
  );
  expect(order(container)).toEqual(["chat", "agents", "upNext", "betweenChats"]);
});

test("a thread's or Bot's activity slot stays first, before the chat slot", () => {
  const { container } = render(
    <HomeTab
      activity={slot("activity")}
      chat={slot("chat")}
      agents={slot("agents")}
      upNext={null}
    />,
  );
  expect(order(container)).toEqual(["activity", "chat", "agents"]);
});

test("without a chat slot the order is activity, agents, between chats, up next", () => {
  const { container } = render(
    <HomeTab
      activity={slot("activity")}
      agents={slot("agents")}
      betweenChats={slot("betweenChats")}
      upNext={slot("upNext")}
    />,
  );
  expect(order(container)).toEqual(["activity", "agents", "betweenChats", "upNext"]);
});

test("null and false chat slots leave the old order and draw nothing for chat", () => {
  for (const chat of [null, false, undefined]) {
    const { container } = render(
      <HomeTab chat={chat} agents={slot("agents")} betweenChats={slot("b")} upNext={slot("u")} />,
    );
    expect(order(container)).toEqual(["agents", "b", "u"]);
    cleanup();
  }
});
