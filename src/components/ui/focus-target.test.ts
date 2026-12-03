// @vitest-environment node
import { describe, expect, it } from "vitest";
import { focusTarget } from "./focus-target";

// Runs without a DOM, as the server does when it renders a popup that says where its focus goes: a dashboard
// answered 500 because the helper named `HTMLElement` there.
describe("focusTarget, where no browser is", () => {

  it("reads a ref when the popup opens, not when it renders", () => {
    const field = { nodeType: 1 } as HTMLElement;
    const ref: { current: HTMLElement | null } = { current: null };
    const setting = focusTarget(ref) as () => HTMLElement | null | undefined;
    ref.current = field;
    expect(setting()).toBe(field);
  });

  it("passes an element, a selector and a keyword as they are", () => {
    const field = { nodeType: 1 } as HTMLElement;
    expect([focusTarget(field), focusTarget("#name"), focusTarget("content"), focusTarget(undefined)])
      .toEqual([field, "#name", "content", undefined]);
  });

  it("leaves the choice to the popup when a function names no element", () => {
    const field = { nodeType: 1 } as HTMLElement;
    const answers = [field, true, false, null, undefined].map((answer) =>
      (focusTarget(() => answer) as () => HTMLElement | null | undefined)());
    expect(answers).toEqual([field, undefined, undefined, undefined, undefined]);
  });
});
