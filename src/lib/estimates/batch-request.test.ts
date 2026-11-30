import { expect, it } from "vitest";
import { canonicalizeEstimateBatchOperations } from "@/lib/estimates/batch-request";
it("keeps manual and automatic K FO provenance in canonical request identity", () => {
  for (const manual of [false, true]) {
    expect(
      canonicalizeEstimateBatchOperations([
        {
          op: "update",
          id: "00000000-0000-4000-8000-000000000001",
          data: { k_fo: 1.017, k_fo_manual: manual },
        },
      ])[0],
    ).toMatchObject({ data: { k_fo: 1.017, k_fo_manual: manual } });
  }
});

it("compares a section redo request with its receipt after PostgreSQL reorders the proof keys", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const first = "00000000-0000-4000-8000-00000000000a";
  const last = "00000000-0000-4000-8000-00000000000b";
  const request = canonicalizeEstimateBatchOperations([{ op: "delete", id, undo_creation_proofs: { [last]: id, [first]: id } }]);
  const receipt = canonicalizeEstimateBatchOperations([{ op: "delete", id, undo_creation_proofs: { [first]: id, [last]: id } }]);
  expect(JSON.stringify(request)).toBe(JSON.stringify(receipt));
});
