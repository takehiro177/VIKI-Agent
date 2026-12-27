/** A message to another chat, as the server's events tell it, live and from history. */
import { expect, test } from "vitest";
import type { Envelope, HistoryPage } from "../protocol";
import { applyEnvelope, applyHistoryPage } from "./sessionReducer";
import { emptyView, type SessionView } from "./view";

const CHAT = "aaaaaaaa-1111-4111-8111-111111111111";
const USER = { type: "user.message", data: { text: "Tell the release chat", command: "", at: "" } };
const started = (over: object = {}) => ({
  type: "tool.started",
  data: {
    block_id: "t1",
    tool: "mcp__viki__message_chat",
    row: { head: "viki·message_chat", rest: "release", tail: "" },
    parent_id: "",
    message: { chat: "release" },
    ...over,
  },
});
const done = (message: object, is_error = false) => ({
  type: "tool.done",
  data: { block_id: "t1", is_error, summary: "", preview: "", tail: "", message },
});
const SENT = { title: "Release 0.3", chat: CHAT, joined: true, refused: "" };

const live = (items: unknown[]): SessionView =>
  items.reduce<SessionView>(
    (view, item) =>
      applyEnvelope(view, {
        v: 2,
        session_id: "s1",
        generation: "11111111-1111-4111-8111-111111111111",
        request_id: "",
        seq: view.seq + 1,
        ...(item as object),
      } as unknown as Envelope),
    emptyView("s1"),
  );
const blocks = (view: SessionView) => view.turns.flatMap((turn) => turn.blocks);

test("a call is a line of its own, first with the name the agent used", () => {
  expect(blocks(live([USER, started()]))).toEqual([
    {
      kind: "message",
      id: "t1",
      title: "release",
      childId: "",
      status: "asking",
      joined: false,
      refusal: "",
    },
  ]);
});

test("its answer names the chat, live and from history", () => {
  const items = [USER, started(), done(SENT)];
  const page = { events: items, next_before_uuid: null } as unknown as HistoryPage["data"];
  const expected = [
    {
      kind: "message",
      id: "t1",
      title: "Release 0.3",
      childId: CHAT,
      status: "sent",
      joined: true,
      refusal: "",
    },
  ];
  expect(blocks(live(items))).toEqual(expected);
  expect(blocks(applyHistoryPage(emptyView("s1"), page))).toEqual(expected);
});

test("a refusal keeps the app's code, and one that is not the app's has none", () => {
  const app = done({ title: "", chat: "", joined: false, refused: "declined" }, true);
  expect(blocks(live([USER, started(), app]))).toMatchObject([
    { status: "refused", refusal: "declined", title: "release", childId: "" },
  ]);
  const { message: _none, ...bare } = done({}, true).data;
  expect(blocks(live([USER, started(), { type: "tool.done", data: bare }]))).toMatchObject([
    { status: "refused", refusal: "" },
  ]);
});

test("a subagent's call stays a tool row", () => {
  expect(blocks(live([USER, started({ parent_id: "a1" })]))).not.toMatchObject([
    { kind: "message" },
  ]);
});

test("a message from another chat says who wrote it and is no handed-over work", () => {
  const sent_from = { agent: "codex", title: "T3 plan" };
  const view = live([{ type: "user.message", data: { ...USER.data, sent_from } }]);
  expect(view.turns[0]?.user).toMatchObject({ sentFrom: sent_from });
  expect(view.turns[0]?.user?.fromAgent).toBeUndefined();
});
