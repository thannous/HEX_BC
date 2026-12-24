import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { RiskBadge } from "./RiskBadge";

it("says the risk in words, with its score when there is one", () => {
  render(<><RiskBadge state="critical" score={82} /><RiskBadge state="unknown" score={null} /><RiskBadge state="low" score={0} /></>);
  expect(screen.getByText("Risque critique · 82/100")).toBeVisible();
  expect(screen.getByText("Risque non évalué")).toBeVisible();
  expect(screen.getByText("Risque faible · 0/100")).toBeVisible();
});
