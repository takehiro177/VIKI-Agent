import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { VaultUpdateNotice, type VaultUpdateNoticeProps } from "./VaultUpdateNotice";

afterEach(cleanup);

const files = {
  state: "available" as const,
  from_version: 32,
  to_version: 33,
  notify: true,
  items: [],
  agents: null,
};

function show(over: Partial<VaultUpdateNoticeProps>) {
  const props: VaultUpdateNoticeProps = {
    files: null,
    bots: 0,
    onReviewFiles: vi.fn(),
    onReviewInChat: vi.fn(),
    onReviewBots: vi.fn(),
    onDismiss: vi.fn(),
    ...over,
  };
  return { props, ...render(<VaultUpdateNotice {...props} />) };
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const buttons = () => screen.getAllByRole("button").map((button) => button.textContent);

test("nothing to tell renders nothing", () => {
  expect(show({}).container.firstChild).toBeNull();
});

test("a starter vault offers Review files and Dismiss", () => {
  const { props } = show({ files });
  expect(screen.getByRole("status").textContent).toContain(
    "VIKI Agent has newer files for this vault (starter version 33).",
  );
  expect(buttons()).toEqual(["Review files", "Dismiss until the next version"]);
  click("Review files");
  click("Dismiss until the next version");
  expect(props.onReviewFiles).toHaveBeenCalledOnce();
  expect(props.onDismiss).toHaveBeenCalledOnce();
});

test("a hand-built vault reviews in a chat", () => {
  const hand = { ...files, hand_built: true as const };
  const { props } = show({ files: hand });
  expect(screen.getByRole("status").textContent).toContain(
    "VIKI Agent's starter files changed in version 33. Compare them with yours before you take any.",
  );
  expect(screen.queryByRole("button", { name: "Review files" })).toBeNull();
  click("Review in a chat");
  expect(props.onReviewInChat).toHaveBeenCalledWith(hand);
});

test("both parts share one strip", () => {
  const { props } = show({ files, bots: 2 });
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(screen.getByRole("status").textContent).toContain(
    "2 team Bots have text that differs from the latest.",
  );
  expect(buttons()).toEqual(["Review files", "Review Bot text", "Dismiss until the next version"]);
  click("Review Bot text");
  expect(props.onReviewBots).toHaveBeenCalledOnce();
});

test("one Bot is counted in the singular", () => {
  show({ bots: 1 });
  expect(screen.getByRole("status").textContent).toContain(
    "1 team Bot has text that differs from the latest.",
  );
});
