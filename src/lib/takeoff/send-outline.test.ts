import { describe, expect, it } from "vitest";

import { buildEstimateOutline, type EstimateOutline, type OutlineObservation } from "./estimate-outline";
import { reviewDecisions, remainingWarnings } from "./review-decisions";
import { hasSendClassification, sendOutline } from "./send-outline";
import { takeoffApplyReadiness } from "./apply-readiness";

const row: OutlineObservation = { id: "a", fileId: "plan", itemId: null, page: 1, name: "PLB-01-RDC.pdf",
  label: "Lavabo", unit: "u", category: "Sanitaires", stage: "verified", quantity: 1, note: null };
const draft = (): EstimateOutline => ({ targetId: "request", revision: 5, canEdit: true, live: false, limited: false, interrupted: false,
  ...buildEstimateOutline({ postes: [], estimate: [], observations: [row, { ...row, id: "b", fileId: "plan2" },
    { ...row, id: "c", category: "Plomberie" }] }) });

describe("sendOutline", () => {
  it("only derives the destination from the works being sent, never a vector label or an excluded alternative", () => {
    const rows = new Map([
      ["valve", { metadata: {} }],
      ["pipe", { metadata: { vector: { kind: "network" }, category: "réseau (lecture vectorielle)" } }],
      ["basin", { metadata: { category: "Appareils sanitaires" } }],
      ["classified", { metadata: { vector: { kind: "network" }, category: "Distribution EF" } }],
    ]);
    expect(hasSendClassification(0, [{ item_id: "valve" }], rows)).toBe(false);
    expect(hasSendClassification(0, [{ item_id: "pipe" }], rows)).toBe(false);
    expect(hasSendClassification(1, [{ item_id: "pipe" }], rows)).toBe(true);
    expect(hasSendClassification(0, [{ item_id: "classified" }], rows)).toBe(true);
    expect(hasSendClassification(0, [{ item_id: "basin" }], rows)).toBe(true);
  });
  it("uses only the selected origins and follows a renamed subchapter under the exact existing parent", () => {
    const outline = draft();
    outline.sections[0].children[0].title = "Lavabos et robinetterie";
    const route = sendOutline(outline, ["b"], [
      { item_type: "section", id: "root", parent_id: null, title: "Sanitaires" },
      { item_type: "section", id: "elsewhere", parent_id: "other", title: "Lavabos et robinetterie" },
    ]);
    expect(route?.tree).toMatchObject([
      { id: "root", parent: null, items: [] },
      { id: null, parent: 0, path: "Sanitaires › Lavabos et robinetterie", items: ["b"] },
    ]);
    expect(route?.revision).toBe(5);
  });
  it("refuses ambiguous siblings and missing origins", () => {
    expect(sendOutline(draft(), ["a"], ["x", "y"].map(id =>
      ({ item_type: "section", id, parent_id: null, title: "Sanitaires" })))).toBeNull();
    expect(sendOutline(draft(), ["gone"], [])).toBeNull();
    expect(sendOutline(draft(), ["a"], [], 1)).toBeNull();
  });
  it("keeps a reply outside the send until its own review, replacing only its exact warning", () => {
    const outline = draft();
    const section = outline.sections[0].children[0];
    const work = "Lavabo avec mitigeur existant – LV-A2";
    section.lines.push({ title: "Remplacement · LV-A2", origins: [], key: "key", match: "key", provisional: true, unit: null, overlap: false });
    section.dialogue = { pending: 0, questions: [{ job: "rdc", key: "q", question: "Conserver ?", work,
      file: "plan", source: row.name, page: 1, answer: { text: "Remplacer", delivered: false, lineKey: "key", decision: "replace" } }] };
    const pending = reviewDecisions(outline, "rdc");
    expect(pending).toHaveLength(1);
    expect(reviewDecisions(outline, "autre")).toEqual([]);
    const current = "PLB-01-RDC.pdf · page 1 — À préciser · Lavabo LV-A2 : conserver ?";
    const others = [current.replace("page 1", "page 2"), current.replace("LV-A2","LV-A21"), current.replace("RDC","R1")];
    expect(remainingWarnings([current, ...others], pending)).toEqual(others);
    expect(takeoffApplyReadiness({ includedCount: 1, pendingReview: true, jobStatus: "completed", hasDirtyOrSaving: false,
      hasSaveErrors: false, hasBlockingAnomalies: false, dpgfPending: false, dpgfError: false, dpgfExceptions: false,
      guardBlockedCount: 0, isAdmin: true }).canOpen).toBe(false);
  });
});
