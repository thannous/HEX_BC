import { describe, expect, it, vi } from "vitest";

import { batchEstimateOperations } from "@/lib/estimates/batch-operations-client";
import { batchDeleteEstimateOperationSchema } from "@/lib/estimates/schemas";
import { deleteEstimateV3Items } from "@/lib/estimates/v3-editor-writer";

vi.mock("@/lib/estimates/batch-operations-client", () => ({ batchEstimateOperations: vi.fn() }));

const uuid = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
const root = uuid(1);
const versionToken = { id: uuid(2), updated_at: "2026-11-30T19:00:00Z" };

describe("redoing a v3 section deletion", () => {
  it.each([1, 1001])("sends only the %i required creation receipts with the atomic section delete", async (protectedCount) => {
    const descendants = Array.from({ length: 1002 }, (_, index) => ({
      id: uuid(index + 3), item_type: "line" as const,
      pricing_status: index < protectedCount ? "not_priced" as const : "priced" as const,
    }));
    const creationKeys = new Map(descendants.map((item, index) => [item.id, uuid(index + 2000)]));
    const proofs = Object.fromEntries(creationKeys.entries().take(protectedCount));
    vi.mocked(batchEstimateOperations).mockImplementationOnce(async (_versionId, _updatedAt, operations) => {
      expect(operations.map((operation) => batchDeleteEstimateOperationSchema.parse(operation)))
        .toEqual([{ op: "delete", id: root, undo_creation_proofs: proofs }]);
      return { committed: true, results: [], versionToken };
    });
    await expect(deleteEstimateV3Items(versionToken.id, versionToken.updated_at, [root], creationKeys, descendants))
      .resolves.toEqual(versionToken);
  });
});
