import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { expect, it } from "vitest";
import { SurfaceDeductionsReport, type MeasuredSurface } from "./SurfaceDeductionPanel";

const surface: MeasuredSurface = { pageId: "page-1", itemId: "item-1", title: "Dalle R+1", sheetLabel: "Plan 07", scaleUsable: true, gross: 100, report: null };

function Workshop() {
  const root = useRef<HTMLElement>(null);
  return <section ref={root} data-testid="atelier">
    <SurfaceDeductionsReport surfaces={[surface]} zoneHref={() => "#"} locate={() => {}} container={root} />
  </section>;
}

it("opens the surface report inside the workshop that hosts it", async () => {
  render(<Workshop />);

  await userEvent.setup().click(screen.getByRole("button", { name: "Rapport des surfaces" }));

  expect(screen.getByTestId("atelier")).toContainElement(await screen.findByRole("dialog", { name: "Rapport des surfaces" }));
});
