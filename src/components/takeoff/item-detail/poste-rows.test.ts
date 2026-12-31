import { expect, it } from "vitest";

import { basinLine } from "@/lib/takeoff/item-detail.test-fixtures";
import { MANUAL_POSTE_REASON } from "@/lib/takeoff/manual-poste-contracts";
import { posteRows } from "./poste-rows";

// Both are measured by hand on the plan: only one was added by the member.
it("says « à la main » of a poste the member added, not of one of the DPGF used on the plan", () => {
  const [reading] = basinLine.readings;
  const readings = [{ ...reading!, answer: { ...reading!.answer!, reasonCode: MANUAL_POSTE_REASON } }];
  const { rows } = posteRows({ shownLines: (["manual", "dpgf"] as const).map((origin) => ({ ...basinLine, origin, readings })),
    fresh: {}, listTotal: null, showPosteDecision: false, plan: null });
  expect(rows.map(({ manual }) => manual)).toEqual([true, false]);
});
