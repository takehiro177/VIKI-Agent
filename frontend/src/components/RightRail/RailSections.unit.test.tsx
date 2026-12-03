/**
 * UpNextSection: the Up next rail group. This test only checks that whatever is passed in
 * lands in the right place.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { UpNextSection } from "./RailSections";

afterEach(cleanup);

test("UpNextSection always renders routines inside a rail-up-next wrapper", () => {
  const { container } = render(<UpNextSection routines={<div data-testid="routines" />} />);
  const wrapper = container.querySelector(".rail-up-next");
  expect(wrapper).not.toBeNull();
  expect(wrapper?.children).toHaveLength(1);
  expect(wrapper?.firstElementChild?.getAttribute("data-testid")).toBe("routines");
});
