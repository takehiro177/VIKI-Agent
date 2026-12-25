/** RateLimitCard with the agent's name and the way on. The data-only rendering is pinned by
 * accept/m2b3/errors.accept.test.tsx; here it is only checked that nothing new appears in it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { RateLimitCard } from "./ErrorCard";

afterEach(cleanup);

const at = new Date(2026, 8, 12, 21, 0).getTime() / 1000;
const rejected = { status: "rejected", kind: "five_hour", resets_at: at };
const card = (container: HTMLElement) => container.textContent ?? "";

test("with only the reading the card is as before", () => {
  const { container } = render(<RateLimitCard data={rejected} />);
  expect(card(container)).toContain("Usage limit reached");
  expect(card(container)).not.toContain("What it did so far is kept.");
  expect(screen.queryByRole("button")).toBeNull();
});

test("a named agent is in the title of a rejected limit", () => {
  const { container } = render(<RateLimitCard data={rejected} agent="Codex" />);
  expect(card(container)).toContain("Codex has reached its usage limit");
});

test("a stopped reply says when usage resets and that the work is kept", () => {
  const { container } = render(<RateLimitCard data={rejected} agent="Codex" stopped />);
  expect(card(container)).toMatch(
    /Usage resets at (?:9\/12 )?21:00\. What it did so far is kept\./,
  );
});

test("a stopped reply with no reset time asks to wait", () => {
  const { container } = render(
    <RateLimitCard data={{ ...rejected, resets_at: 0 }} agent="Claude Code" stopped />,
  );
  expect(card(container)).toContain("Wait a while, then send again. What it did so far is kept.");
  expect(card(container)).toContain("Claude Code has reached its usage limit");
});

test("the way on is a button that runs once per click", () => {
  const onContinue = vi.fn();
  render(
    <RateLimitCard
      data={rejected}
      agent="Codex"
      stopped
      way={{ label: "Continue with Claude Code", onContinue }}
    />,
  );
  const button = screen.getByRole("button", { name: "Continue with Claude Code" });
  expect(button.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(button);
  expect(onContinue).toHaveBeenCalledOnce();
});

test("a blocked way on stays readable and does nothing", () => {
  const onContinue = vi.fn();
  render(
    <RateLimitCard
      data={rejected}
      agent="Codex"
      stopped
      way={{ label: "Continue with Claude Code", onContinue, blocked: "Sign in first." }}
    />,
  );
  const button = screen.getByRole("button", { name: "Continue with Claude Code" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  const reason = button.getAttribute("aria-describedby");
  expect(document.getElementById(reason as string)?.textContent).toBe("Sign in first.");
  fireEvent.click(button);
  expect(onContinue).not.toHaveBeenCalled();
});

test("a warning keeps its own title", () => {
  const { container } = render(
    <RateLimitCard data={{ ...rejected, status: "allowed_warning" }} agent="Codex" />,
  );
  expect(card(container)).toContain("Approaching the usage limit");
  expect(card(container)).not.toContain("has reached");
});

test.each([
  ["seven_day_opus", "Opus"],
  ["seven_day_sonnet", "Sonnet"],
])("a rejected %s limit names the model", (kind, model) => {
  const { container } = render(
    <RateLimitCard data={{ ...rejected, kind }} agent="Claude Code" stopped />,
  );
  expect(card(container)).toContain(`Claude Code has reached its usage limit for ${model}`);
});
