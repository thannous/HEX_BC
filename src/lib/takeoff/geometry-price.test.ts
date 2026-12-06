import { expect, it } from "vitest";
import { activeTraceContribution } from "./geometry-price";
it("limits deductions to the active contribution of the selected job after merging two jobs", () => {
  const [a, b, partA, partB] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const line = {
    source_job_id: b,
    quantity: 8,
    source_metadata: {
      takeoff_contributions: {
        job_id: b,
        item_ids: [partA, partB],
        parts: [
          { job_id: a, takeoff_item_ids: [partA], quantity: 3 },
          { job_id: b, takeoff_item_ids: [partB], quantity: 5 },
        ],
      },
    },
  };
  expect(activeTraceContribution(line, partA, a)?.quantity).toBe(3);
  expect(activeTraceContribution(line, partB, a)).toBeNull();
  expect(activeTraceContribution({ ...line, source_job_id: crypto.randomUUID() }, partA, a)).toBeNull();
});
