/** WorkTab only places slots: order, the uncommitted fallback, and no empty wrappers. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { WorkTab } from "./WorkTab";

afterEach(cleanup);

const order = (container: HTMLElement): string[] =>
  [...container.children].map((el) => el.getAttribute("data-testid") ?? el.className);

const slot = (id: string) => <i data-testid={id} />;

describe("WorkTab slots", () => {
  test("tiles, notes, shared, code, pull, branch in that order", () => {
    const { container } = render(
      <WorkTab
        branch={slot("branch")}
        pull={slot("pull")}
        code={slot("code")}
        shared={slot("shared")}
        notes={slot("notes")}
        tiles={slot("tiles")}
      />,
    );
    expect(order(container)).toEqual(["tiles", "notes", "shared", "code", "pull", "branch"]);
  });

  test("the branch tree comes after the branch slot, and alone it is not empty", () => {
    const { container } = render(
      <WorkTab tree={slot("tree")} branch={slot("branch")} pull={slot("pull")} />,
    );
    expect(order(container)).toEqual(["pull", "branch", "tree"]);
    cleanup();
    const alone = render(<WorkTab tree={slot("tree")} />);
    expect(order(alone.container)).toEqual(["tree"]);
    expect(alone.container.querySelector(".rail-empty")).toBeNull();
  });

  test("the uncommitted line shows only when notes is absent", () => {
    const without = render(<WorkTab tiles={slot("tiles")} uncommitted={2} />);
    expect(order(without.container)).toEqual(["tiles", "rail-uncommitted"]);
    cleanup();
    const withNotes = render(
      <WorkTab tiles={slot("tiles")} uncommitted={2} notes={slot("notes")} />,
    );
    expect(order(withNotes.container)).toEqual(["tiles", "notes"]);
  });

  test("null, undefined and false slots draw nothing and no empty-text", () => {
    const { container } = render(
      <WorkTab notes={null} shared={false} pull={undefined} branch={slot("branch")} />,
    );
    expect(order(container)).toEqual(["branch"]);
    expect(container.querySelector(".rail-empty")).toBeNull();
  });

  test("only falsy slots keep the empty text", () => {
    const { container } = render(
      <WorkTab notes={null} shared={false} pull={null} branch={false} />,
    );
    expect(container.querySelector(".rail-empty")?.textContent).toBe(
      "No vault or project to show.",
    );
  });
});
