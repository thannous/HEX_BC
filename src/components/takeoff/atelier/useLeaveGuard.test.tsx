import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect, type RefObject } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useLeaveGuard } from "@/components/takeoff/atelier/useLeaveGuard";

// The atelier's guard on its ways out, as the member meets it. The way it failed, written before the code: in plan mode
// « Validez ou annulez d’abord… » stayed on screen after the member validated or cancelled what was under way, until
// the next attempt to leave.

/** A task on the plan, as the viewer and the count report theirs: from a layout effect, each time it changes. */
function Task({ guard, active }: { guard: RefObject<(() => boolean) | null>; active: boolean }) {
  useLayoutEffect(() => {
    guard.current = () => active;
    return () => { guard.current = null; };
  }, [guard, active]);
  return null;
}

function Screen({ active, step = 0 }: { active: boolean; step?: number }) {
  const { guard, allowLeave, held } = useLeaveGuard();
  return <>
    <Task key={step} guard={guard} active={active} />
    <button type="button" onClick={() => allowLeave()}>Feuille suivante</button>
    {held ? <p role="status">Validez ou annulez d&apos;abord ce qui est en cours sur le plan.</p> : null}
  </>;
}

const note = () => screen.queryByText("Validez ou annulez d'abord ce qui est en cours sur le plan.");

afterEach(cleanup);

describe("useLeaveGuard", () => {
  it("says a leave was held only while what held it lasts", () => {
    const { rerender } = render(<Screen active={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Feuille suivante" }));
    expect(note()).not.toBeInTheDocument();

    rerender(<Screen active />);
    expect(note()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Feuille suivante" }));
    expect(note()).toBeInTheDocument();

    // Validated or cancelled: the note goes at once, and a later task does not bring it back without a new attempt.
    act(() => rerender(<Screen active={false} />));
    expect(note()).not.toBeInTheDocument();
    rerender(<Screen active />);
    expect(note()).not.toBeInTheDocument();
  });

  it("keeps the note while the task goes on, one part at work taking over from another", () => {
    const { rerender } = render(<Screen active />);
    fireEvent.click(screen.getByRole("button", { name: "Feuille suivante" }));
    expect(note()).toBeInTheDocument();
    // A point added to a scale check: the part at work clears the guard, then sets it again, in one commit.
    rerender(<Screen active step={1} />);
    expect(note()).toBeInTheDocument();
  });
});
