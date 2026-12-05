import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/takeoff/plan-location-client", () => ({
  fetchTakeoffJobPlanLocations: vi.fn(async () => { throw new Error("Lecture des cartouches impossible (fictive)."); }),
}));

import { TakeoffPlanLocationsPanel } from "@/components/takeoff/TakeoffPlanLocationsPanel";

afterEach(() => cleanup());

// The independent review of the redrawn review: the panel's load error went from an alert to a status line. An error is
// an alert. Written before the fix.
describe("TakeoffPlanLocationsPanel", () => {
  it("says a failed read as an alert", async () => {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <TakeoffPlanLocationsPanel jobId="11111111-1111-4111-8111-111111111111" />
      </SWRConfig>
    );
    fireEvent.click(screen.getByRole("button", { name: "Afficher le bâtiment et le niveau des plans" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Lecture des cartouches impossible (fictive).");
  });
});
