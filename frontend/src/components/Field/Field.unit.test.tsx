import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Field } from "./Field";

afterEach(cleanup);

describe("Field", () => {
  it("ties the label to the control by id and omits an absent description", () => {
    render(<Field label="Name">{(c) => <input {...c} />}</Field>);
    const input = screen.getByLabelText("Name");
    expect(screen.getByText("Name").getAttribute("for")).toBe(input.id);
    expect(input.hasAttribute("aria-describedby")).toBe(false);
  });

  it("describes the control by its hint", () => {
    render(
      <Field label="Name" hint="Shown in the list">
        {(c) => <input {...c} />}
      </Field>,
    );
    const hint = screen.getByText("Shown in the list");
    expect(screen.getByLabelText("Name").getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("names a native group from visible text and references its hint", () => {
    const { container } = render(
      <Field label="Vaults" hint="Choose vaults" group>
        {(c) => (
          <fieldset {...c}>
            <input aria-label="Main" type="checkbox" />
          </fieldset>
        )}
      </Field>,
    );
    const group = screen.getByRole("group", { name: "Vaults" });
    const title = screen.getByText("Vaults");
    const hint = screen.getByText("Choose vaults");
    expect(title.tagName).not.toBe("LABEL");
    expect(group.getAttribute("aria-labelledby")).toBe(title.id);
    expect(group.getAttribute("aria-describedby")).toBe(hint.id);
    expect(container.querySelectorAll("label[for]")).toHaveLength(0);
    const ids = [...container.querySelectorAll("[id]")].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
