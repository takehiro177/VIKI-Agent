import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { AgentIcon, ChatMark, LetterTile, VikiMark } from "./AgentMark";

describe("AgentIcon", () => {
  test("draws the agent's bundled file, decorative and at the asked size", () => {
    const { container } = render(<AgentIcon agent="codex" size={14} />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/logos/agents/codex.svg");
    expect(img?.getAttribute("alt")).toBe("");
    expect(img?.getAttribute("aria-hidden")).toBe("true");
    expect(img?.getAttribute("width")).toBe("14");
    expect(img?.getAttribute("height")).toBe("14");
    expect(img?.classList.contains("agent-icon")).toBe(true);
  });

  test("an agent with a dark file draws both, one per theme", () => {
    const { container } = render(<AgentIcon agent="copilot" />);
    const pair = container.querySelector(".agent-icon-pair");
    expect(pair?.getAttribute("aria-hidden")).toBe("true");
    const srcs = Array.from(pair?.querySelectorAll("img") ?? []).map((img) => [
      img.className,
      img.getAttribute("src"),
    ]);
    expect(srcs).toEqual([
      ["agent-icon agent-icon-light", "/logos/agents/copilot.svg"],
      ["agent-icon agent-icon-dark", "/logos/agents/copilot-dark.svg"],
    ]);
  });

  test("the shell draws the terminal glyph", () => {
    const { container } = render(<AgentIcon agent="shell" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg.ico")).not.toBeNull();
  });

  test("an id with no icon gets a letter tile from its label, else from the id", () => {
    const { container, rerender } = render(<AgentIcon agent="newcomer" label="Zeta Code" />);
    expect(container.querySelector(".mark-tile")?.textContent).toBe("Z");
    rerender(<AgentIcon agent="newcomer" />);
    expect(container.querySelector(".mark-tile")?.textContent).toBe("N");
  });

  test("an id named like an Object.prototype member is not an icon", () => {
    const { container } = render(<AgentIcon agent="constructor" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".mark-tile")?.textContent).toBe("C");
  });

  test("a menu item keeps its name exactly: the icon adds no text", () => {
    render(
      <div role="menu">
        <div role="menuitem" tabIndex={-1}>
          <AgentIcon agent="cursor" />
          Cursor CLI
        </div>
        <div role="menuitem" tabIndex={-1}>
          <AgentIcon agent="missing" label="Missing" />
          Missing
        </div>
      </div>,
    );
    expect(screen.getByRole("menuitem", { name: "Cursor CLI" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Missing" })).toBeTruthy();
  });
});

describe("LetterTile", () => {
  test("takes the first character of the trimmed name, upper-cased", () => {
    const { container, rerender } = render(<LetterTile name="  qwen local" />);
    const tile = container.querySelector(".mark-tile");
    expect(tile?.textContent).toBe("Q");
    expect(tile?.getAttribute("data-size")).toBe("16");
    rerender(<LetterTile name="😀 smile" size={20} />);
    expect(container.querySelector(".mark-tile")?.textContent).toBe("😀");
    rerender(<LetterTile name="   " />);
    expect(container.querySelector(".mark-tile")?.textContent).toBe("?");
  });
});

describe("ChatMark", () => {
  test("Claude Code on the default sign-in and while the model is unknown", () => {
    for (const model of ["claude-sonnet-5", "default", "opus[1m]", null, undefined, ""]) {
      const { container, unmount } = render(<ChatMark model={model} />);
      expect(container.querySelector('img[src="/logos/agents/claude.svg"]')).not.toBeNull();
      expect(container.querySelector(".mark-tile")).toBeNull();
      unmount();
    }
  });

  test("a saved connection's chat gets a tile named after the connection", () => {
    const model = "viki-llm/0f8fad5b-d9cb-469f-a165-70867728950e/qwen3-coder";
    const { container, rerender } = render(<ChatMark model={model} connection="Local Qwen" />);
    expect(container.querySelector(".viki-mark")).toBeNull();
    expect(container.querySelector(".mark-tile")?.textContent).toBe("L");
    // Before the connection list is read, the model's own id names it.
    rerender(<ChatMark model={model} connection={null} />);
    expect(container.querySelector(".mark-tile")?.textContent).toBe("Q");
  });
});

test("VikiMark draws the launcher's own mark file, decorative", () => {
  const { container } = render(<VikiMark size={14} />);
  const mark = container.querySelector(".viki-mark");
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
  expect(mark?.getAttribute("data-size")).toBe("14");
  expect(mark?.querySelector("img")?.getAttribute("src")).toBe("/brand/mark.png?v=8085d423");
  expect(mark?.querySelector("img")?.getAttribute("alt")).toBe("");
});
