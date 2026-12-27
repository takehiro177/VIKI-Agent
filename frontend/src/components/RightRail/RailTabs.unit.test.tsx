/**
 * RailTabs: the right sidebar's WAI-ARIA tablist and its five always-mounted panels, plus the
 * Home, Work and Files slot layouts that fill them.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";
import { FilesTab } from "./FilesTab";
import { HomeTab } from "./HomeTab";
import { NeedsMark } from "./NeedsMark";
import { RAIL_TABS, type RailTabId, RailTabs } from "./RailTabs";
import { WorkTab } from "./WorkTab";

afterEach(cleanup);

function Stateful({ start = "home" }: { start?: RailTabId }): ReactElement {
  const [selected, setSelected] = useState<RailTabId>(start);
  return (
    <RailTabs
      id="r"
      selected={selected}
      onSelect={setSelected}
      home={<div data-testid="home-child" />}
      work={<div data-testid="work-child" />}
      overview={null}
      connectors={<div data-testid="connectors-child" />}
      files={<div data-testid="files-child" />}
    />
  );
}

const tabEls = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
];

describe("RailTabs", () => {
  test("tabs are Home, Work, Overview, Connectors, Files in order", () => {
    expect(RAIL_TABS.map((t) => t.id)).toEqual(["home", "work", "overview", "connectors", "files"]);
    const { container } = render(<Stateful />);
    expect(tabEls(container).map((el) => el.textContent)).toEqual([
      "Home",
      "Work",
      "Overview",
      "Connectors",
      "Files",
    ]);
    expect(screen.getByRole("tablist").getAttribute("aria-label")).toBe("Right sidebar");
  });

  test("icon-only tabs keep their labels and show distinct glyphs for each panel", () => {
    render(<Stateful />);
    const names = ["home", "gitBranch", "dashboard", "plug", "document"];
    const paths = RAIL_TABS.map(({ label }, index) => {
      const tab = screen.getByRole("tab", { name: label });
      expect(tab.title).toBe(label);
      const icon = tab.querySelector('svg.ico[aria-hidden="true"]');
      expect(icon?.getAttribute("data-icon")).toBe(names[index]);
      return icon?.querySelector("path")?.getAttribute("d");
    });
    expect(paths.every(Boolean)).toBe(true);
    expect(new Set(paths).size).toBe(RAIL_TABS.length);
  });

  test("a marked tab keeps its name and is described by its mark", () => {
    render(
      <RailTabs
        id="r"
        selected="home"
        onSelect={() => {}}
        home={null}
        work={null}
        overview={null}
        connectors={null}
        files={null}
        marks={{ work: <NeedsMark /> }}
      />,
    );
    expect(screen.getByRole("tab", { name: "Work", description: "Needs you" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Home" }).hasAttribute("aria-describedby")).toBe(false);
  });

  test("aria-selected and tabIndex follow selected", () => {
    const { container } = render(<Stateful start="work" />);
    const tabs = tabEls(container);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
      "false",
      "false",
      "false",
    ]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
  });

  test("each tab controls a panel that is labelled by it", () => {
    const { container } = render(<Stateful />);
    for (const tab of tabEls(container)) {
      const panel = container.querySelector(`#${tab.getAttribute("aria-controls")}`);
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
      expect(panel?.getAttribute("data-tab")).toBe(tab.getAttribute("data-tab"));
    }
  });

  test("only the selected panel is visible, and clicking selects", () => {
    const { container } = render(<Stateful />);
    const hiddenTabs = () =>
      [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
        .filter((p) => !p.hidden)
        .map((p) => p.getAttribute("data-tab"));
    expect(hiddenTabs()).toEqual(["home"]);
    fireEvent.click(tabEls(container)[4] as HTMLElement);
    expect(hiddenTabs()).toEqual(["files"]);
  });

  test("a panel's child stays the same node after the selection changes", () => {
    const { container } = render(<Stateful />);
    const before = screen.getByTestId("work-child");
    fireEvent.click(tabEls(container)[1] as HTMLElement);
    expect(screen.getByTestId("work-child")).toBe(before);
  });

  test.each([
    ["ArrowRight", 0, 1],
    ["ArrowRight", 4, 0],
    ["ArrowLeft", 1, 0],
    ["ArrowLeft", 0, 4],
    ["Home", 2, 0],
    ["End", 1, 4],
  ])("%s on tab %i moves selection and focus to tab %i", (key, from, to) => {
    const { container } = render(<Stateful start={(RAIL_TABS[from] as { id: RailTabId }).id} />);
    const tabs = tabEls(container);
    (tabs[from] as HTMLElement).focus();
    act(() => {
      fireEvent.keyDown(tabs[from] as HTMLElement, { key });
    });
    expect((tabs[to] as HTMLElement).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[to] as HTMLElement);
  });

  test("other keys are ignored and not prevented", () => {
    const { container } = render(<Stateful />);
    const tabs = tabEls(container);
    const notPrevented = fireEvent.keyDown(tabs[0] as HTMLElement, { key: "a" });
    expect(notPrevented).toBe(true);
    expect((tabs[0] as HTMLElement).getAttribute("aria-selected")).toBe("true");
  });

  test("arrow keys are prevented from scrolling", () => {
    const { container } = render(<Stateful />);
    expect(fireEvent.keyDown(tabEls(container)[0] as HTMLElement, { key: "ArrowRight" })).toBe(
      false,
    );
  });

  test("no chip class and no 'here now' text", () => {
    const { container } = render(<Stateful />);
    expect(container.querySelector(".chip")).toBeNull();
    expect(container.textContent).not.toMatch(/here now/i);
  });

  test("a mark is drawn after the label inside its tab, and the label text stays", () => {
    const { container } = render(
      <RailTabs
        id="r"
        selected="home"
        onSelect={() => {}}
        home={null}
        work={null}
        overview={null}
        connectors={null}
        files={null}
        marks={{ work: <i data-testid="mark" /> }}
      />,
    );
    const work = tabEls(container)[1] as HTMLElement;
    const mark = screen.getByTestId("mark");
    expect(mark.parentElement?.className).toBe("rail-tab-mark");
    expect(work.contains(mark)).toBe(true);
    expect(work.firstChild?.textContent).toBe("Work");
    expect(work.lastElementChild).toBe(mark.parentElement);
    expect(tabEls(container).map((el) => el.querySelector(".rail-tab-mark") !== null)).toEqual([
      false,
      true,
      false,
      false,
      false,
    ]);
  });

  test("no marks, a null mark or a false mark draws no mark wrapper", () => {
    const { container } = render(
      <RailTabs
        id="r"
        selected="home"
        onSelect={() => {}}
        home={null}
        work={null}
        overview={null}
        connectors={null}
        files={null}
        marks={{ work: null, files: false }}
      />,
    );
    expect(container.querySelector(".rail-tab-mark")).toBeNull();
  });

  test("the mark stays on the label's row and adds no height", () => {
    const css = readCss(import.meta.url, "RailTabs.css");
    const rule = ruleIn(css, ".rail-tab-mark");
    expect(rule).toMatch(/margin-left:\s*2px/);
    expect(rule).toMatch(/flex:\s*none/);
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/max-height:\s*1em/);
  });

  test("the tab strip wraps", () => {
    const rule = ruleIn(readCss(import.meta.url, "RailTabs.css"), ".rail-tabs");
    expect(rule).toMatch(/flex-wrap:\s*wrap/);
  });
});

const order = (container: HTMLElement): string[] =>
  [...container.children].map((el) => el.getAttribute("data-testid") ?? el.className);

describe("HomeTab", () => {
  test("renders every slot in order", () => {
    const { container } = render(
      <HomeTab
        activity={<i data-testid="activity" />}
        agents={<i data-testid="agents" />}
        betweenChats={<i data-testid="between" />}
        upNext={<i data-testid="upnext" />}
      />,
    );
    expect(order(container)).toEqual(["activity", "agents", "between", "upnext"]);
  });

  test("skips the optional slots", () => {
    const { container } = render(
      <HomeTab agents={<i data-testid="agents" />} upNext={<i data-testid="upnext" />} />,
    );
    expect(order(container)).toEqual(["agents", "upnext"]);
  });
});

describe("WorkTab", () => {
  test("tiles, uncommitted line, then code", () => {
    const { container } = render(
      <WorkTab tiles={<i data-testid="tiles" />} uncommitted={3} code={<i data-testid="code" />} />,
    );
    expect(order(container)).toEqual(["tiles", "rail-uncommitted", "code"]);
    const note = container.querySelector(".rail-uncommitted");
    expect(note?.textContent).toBe("3 uncommitted");
    expect(note?.getAttribute("title")).toBe("Vault changes not yet committed to git");
  });

  test("0 uncommitted hides the line", () => {
    const { container } = render(<WorkTab tiles={<i />} uncommitted={0} />);
    expect(container.querySelector(".rail-uncommitted")).toBeNull();
    expect(container.querySelector(".rail-empty")).toBeNull();
  });

  test("an empty tab says so", () => {
    const { container } = render(<WorkTab />);
    expect(container.querySelector(".rail-empty")?.textContent).toBe(
      "No vault or project to show.",
    );
  });
});

describe("FilesTab", () => {
  test("renders sources", () => {
    const { container } = render(<FilesTab sources={<i data-testid="src" />} />);
    expect(order(container)).toEqual(["src"]);
    expect(container.querySelector(".rail-empty")).toBeNull();
  });

  test("empty message without sources", () => {
    const { container } = render(<FilesTab />);
    expect(container.querySelector(".rail-empty")?.textContent).toBe("No files in this chat yet.");
  });
});
