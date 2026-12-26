/**
 * NeedsYou: one line with the window's count and Decide, the footer under it, and nothing at all
 * while nothing waits. The two CSS checks on RequestActions.css, whose buttons the runs and the
 * peek use, stay here beside them.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { readCss, ruleIn } from "../../testing/css";
import { NeedsYou } from "./NeedsYou";

afterEach(cleanup);

const region = (n: number) => screen.getByRole("region", { name: `Needs you, ${n} waiting` });

test("renders nothing while nothing waits, footer included", () => {
  const { container } = render(
    <NeedsYou total={0} urgent={false} onDecide={vi.fn()} footer={<p>Notices</p>} />,
  );
  expect(container.innerHTML).toBe("");
});

test("one line: Needs you, the number and Decide, which calls onDecide", () => {
  const onDecide = vi.fn();
  render(<NeedsYou total={3} urgent onDecide={onDecide} />);
  expect(region(3).textContent).toBe("Needs you3Decide ›");
  fireEvent.click(screen.getByRole("button", { name: "Decide" }));
  expect(onDecide).toHaveBeenCalledOnce();
});

test("no Decide without onDecide", () => {
  render(<NeedsYou total={1} urgent />);
  expect(screen.queryByRole("button")).toBeNull();
});

test("the footer sits under the line", () => {
  render(<NeedsYou total={1} urgent={false} footer={<button type="button">Not now</button>} />);
  expect(region(1).querySelector(".needs-you-footer")?.textContent).toBe("Not now");
});

test("urgent and subdued looks", () => {
  const { container, rerender } = render(<NeedsYou total={2} urgent />);
  expect(
    container.querySelector(".needs-you-band--urgent .rail-section-count.attention-count")
      ?.textContent,
  ).toBe("2");
  rerender(<NeedsYou total={2} urgent={false} />);
  expect(container.querySelector(".needs-you-band--urgent")).toBeNull();
  expect(
    container.querySelector(".needs-you-band--subdued .rail-section-count--dim")?.textContent,
  ).toBe("2");
});

test("only later count rises mount a fresh pulse", () => {
  const { container, rerender } = render(<NeedsYou total={1} urgent />);
  const pulse = () => container.querySelector(".needs-you-pulse");
  expect(pulse()).toBeNull();
  rerender(<NeedsYou total={2} urgent />);
  const first = pulse();
  expect(first).not.toBeNull();
  rerender(<NeedsYou total={1} urgent />);
  expect(pulse()).toBe(first);
  rerender(<NeedsYou total={2} urgent />);
  expect(pulse()).not.toBe(first);
});

test("the inline command wraps, keeps its line breaks and scrolls instead of being clipped, wherever it is mounted", () => {
  // The rule is RequestActions' own, not one scoped to a Needs you row: Peek's list of requests
  // shows the same headline and must paint a second line as a second line too.
  const head = ruleIn(readCss(import.meta.url, "RequestActions.css"), ".request-actions-head");
  expect(head).toMatch(/max-height:\s*\d+px/);
  expect(head).toMatch(/overflow-y:\s*auto/);
  expect(head).toMatch(/white-space:\s*pre-wrap/);
  expect(head).toMatch(/overflow-wrap:\s*anywhere/);
  expect(head).not.toMatch(/nowrap|text-overflow|overflow:\s*hidden/);
  // Nothing here narrows it again for one caller.
  expect(readCss(import.meta.url, "NeedsYou.css")).not.toContain("request-actions-head");
});

test("held buttons look held: the dimming rule travels with the buttons, not with this list", () => {
  const dimmed = ruleIn(
    readCss(import.meta.url, "RequestActions.css"),
    ".request-actions-buttons[data-settling] .btn",
  );
  expect(dimmed).toMatch(/opacity:\s*0\.5/);
  expect(readCss(import.meta.url, "NeedsYou.css")).not.toContain("data-settling");
});
