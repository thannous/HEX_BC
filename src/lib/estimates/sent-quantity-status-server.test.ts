import { describe, expect, it, vi } from "vitest";
import { lineTruthSchema } from "./editor-line-truth-schema";
import { resolveEstimateLineTruth } from "./line-truth";
import { readSentQuantityStatuses, sentQuantityStatus } from "./sent-quantity-status-server";

const line = {
  id: "line", item_type: "line" as const, source_provider: "takeoff", source_level: "A",
  source_metadata: { takeoff_item_send: { version: 1 } }, quantity: 3, unit_code: "u",
};
const part = {
  kind: "entered", entry_id: "entry", entry_revision: 3, item_id: "item", plan_logical_id: "plan",
  quantity: 3, unit_code: "u",
};
const count = { ...part, kind: "verified_count", entry_id: null, entry_revision: null };
const entry = { id: "entry", item_id: "item", plan_logical_id: "plan", category: "hypothesis", revision: 3, included: true };
const entries = new Map([[entry.id, entry]]);

describe("quantity evidence for an item sent to the estimate", () => {
  it("keeps a retained hypothesis visible even alongside counts, without claiming a measurement", () => {
    for (const parts of [[count, part], [part, count]]) {
      const status = sentQuantityStatus(line, parts, entries);
      const truth = resolveEstimateLineTruth(line, status);
      expect(truth?.qtyStatus.code).toBe("hypothesis");
      expect(truth?.needsReview).toBe(true);
      expect(truth?.source.detail).toBe("Poste transmis depuis le métré.");
    }
  });

  it("distinguishes a manual calculation from a count and from an unknown revision", () => {
    const current = new Map([[entry.id, { ...entry, category: "documented_calculation" }]]);
    expect(sentQuantityStatus(line, [part], current).label).toBe("Saisie");
    for (const change of [{ revision: 4 }, { item_id: "other" }, { plan_logical_id: "other" }, { included: false }]) {
      const stale = new Map([[entry.id, { ...entry, ...change }]]);
      expect(sentQuantityStatus(line, [part], stale).label).toBe("À vérifier");
    }
    expect(sentQuantityStatus(line, [part], new Map()).label).toBe("À vérifier");
    expect(sentQuantityStatus(line, [], entries).label).toBe("À vérifier");
  });

  it("checks the retained value including the single rounding of the sum of lengths", () => {
    const length = { ...count, kind: "measured", quantity: 1.2, unit_code: "ml" };
    const metres = { ...line, unit_code: "ml" };
    expect(sentQuantityStatus(metres, [length, length], entries).code).toBe("measured");
    expect(sentQuantityStatus(line, [length, length], entries).code).toBe("to_confirm");
    expect(sentQuantityStatus({ ...line, quantity: 8 }, [count], entries).code).toBe("to_confirm");
  });

  it("retains the evidence through the editor contract but not after a local change", () => {
    const status = sentQuantityStatus(line, [count], entries);
    const truth = lineTruthSchema.parse(resolveEstimateLineTruth(line, status));
    expect(resolveEstimateLineTruth(line, truth.qtyStatus)?.qtyStatus.code).toBe("measured");
    for (const change of [{ quantity: 5 }, { unit_code: "ml" }]) {
      expect(resolveEstimateLineTruth({ ...line, ...change }, truth.qtyStatus)?.qtyStatus.code).toBe("to_confirm");
    }
    expect(resolveEstimateLineTruth({ ...line, quantity: null }, status)?.qtyStatus.code).toBe("missing");
    expect(resolveEstimateLineTruth(line)?.qtyStatus.code).toBe("to_confirm");
    expect(resolveEstimateLineTruth({ ...line, source_metadata: null })?.qtyStatus.code).toBe("measured");
  });

  it("does not certify a DPGF maximum as measured and still flags an hypothesis", () => {
    const dpgf = { ...line, quantity: 100, source_provider: "dpgf" };
    const measured = sentQuantityStatus({ ...line, quantity: 60 }, [{ ...count, quantity: 60 }], entries);
    expect(resolveEstimateLineTruth(dpgf, measured)?.qtyStatus.code).toBe("imported_unverified");
    expect(resolveEstimateLineTruth(dpgf, measured)?.needsReview).toBe(true);
    expect(resolveEstimateLineTruth(dpgf, sentQuantityStatus(line, [part], entries))?.qtyStatus.code).toBe("hypothesis");
  });

  it("skips other versions' evidence and degrades safely on an unavailable read", async () => {
    const from = vi.fn(() => { throw new Error("unavailable"); });
    const input = {
      tenantId: "tenant", projectId: "project", targetVersionId: "version", supabase: { from } as never,
    };
    expect((await readSentQuantityStatuses({ ...input, items: [{ ...line, source_metadata: null }] })).size).toBe(0);
    expect(from).not.toHaveBeenCalled();
    const statuses = await readSentQuantityStatuses({ ...input, items: [line] });
    expect(statuses.get(line.id)?.code).toBe("to_confirm");
  });
});
