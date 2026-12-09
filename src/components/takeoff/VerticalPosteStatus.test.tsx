import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { VerticalPosteStatus } from "./VerticalPosteStatus";
import { verticalStatus } from "@/lib/takeoff/vertical-status";

it("labels the sent metres and the current line units independently", () => {
  const id = "ab111111-1111-4111-8111-111111111111";
  const row = verticalStatus.parse({ item_id:id, version_id:id, version_number:1, line_id:id,
    receipt_id:null, status:"stale", sent_quantity:25.3, quantity:38, unit:"m", sent_unit:"m", line_unit:"u", reason:null });
  render(<VerticalPosteStatus projectId={id} rows={[row]} active />);
  expect(screen.getByText(/part au devis 25,3 m/)).toBeTruthy();
  expect(screen.getByRole("link",{name:"ligne chiffrée à 38 u"})).toBeTruthy();
});
