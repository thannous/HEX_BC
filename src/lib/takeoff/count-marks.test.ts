import { describe, expect, it } from "vitest";

import { isTakeoffCountUnit } from "./units";

import {
  parseTakeoffCountMarkEditResult,
  parseTakeoffCountMarksPage,
  parseTakeoffCountMarkSummary,
  takeoffCountMarkEditRefusal,
  takeoffCountMarkSummaryLabel,
  TAKEOFF_COUNT_MARK_EDIT_REFUSALS,
} from "./count-marks";

const uuid = (n: number) => `d5e00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const summaryDocument = {
  answer_id: uuid(1), revision: 2, unit: "u", counted: true, proposed: 0, to_attribute: 0, retained: 4, removed: 2, pending: 0, reread: 4, scope_pages: 2,
  verified_pages: 2, quantity: 4, state: "verified",
  pages: [
    { page: 2, proposed: 0, to_attribute: 0, retained: 3, removed: 1, pending: 0, reread: 3, changed_revision: 2,
      verified_revision: 2, verified_by: uuid(9), verified_at: "2026-11-22T10:00:00+00:00", state: "verified" },
    { page: 7, proposed: 0, to_attribute: 0, retained: 1, removed: 1, pending: 0, reread: 1, changed_revision: 2,
      verified_revision: 2, verified_by: uuid(9), verified_at: "2026-11-22T10:00:00+00:00", state: "verified" },
  ],
};

describe("the database's documents", () => {
  it("reads the server-side count", () => {
    const parsed = parseTakeoffCountMarkSummary(summaryDocument);
    expect(parsed).toMatchObject({ revision: 2, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 4, removed: 2,
      pending: 0, reread: 4, scopePages: 2, verifiedPages: 2, quantity: 4, state: "verified" });
    expect(parsed.pages).toMatchObject([
      { page: 2, retained: 3, removed: 1, reread: 3, changedRevision: 2, verifiedRevision: 2, state: "verified" },
      { page: 7, retained: 1, removed: 1, reread: 1, changedRevision: 2, verifiedRevision: 2, state: "verified" },
    ]);
    expect(parseTakeoffCountMarkSummary({ ...summaryDocument, quantity: null, state: "to_verify_again" }).quantity).toBeNull();
    expect(takeoffCountMarkSummaryLabel({ state: "verified", counted: false })).toBe("Repères vérifiés, sans quantité");
  });

  it("reads a page of marks with its total apart from the number loaded", () => {
    const page = parseTakeoffCountMarksPage({
      answer_id: uuid(1), page: 2, revision: 1, total: 3, loaded: 1, next_after: uuid(20),
      geometry: { version: 1, view_box: [0, 0, 1190.55, 841.89], rotation: 0, user_unit: 1, width: 1190.55, height: 841.89,
        plan_file_id: uuid(100), plan_generation: "generation-fictive-1" },
      marks: [{ mark_id: uuid(20), x: 0.5, y: 0.25, box: null, origin: "machine", position_revision: 1, created_by: null,
        created_job_id: uuid(1010), created_at: "2026-11-22T09:00:00+00:00", moved_by: null, moved_at: null, state: "proposed",
        prior_state: null, reason_code: null, reason_text: null, decided_by: null, decided_at: null,
        possible_duplicates: [uuid(22)],
        others: [{ answer_id: uuid(2), item_id: uuid(301), state: "proposed", revision: 1 }],
        proposals: [{ proposal_id: uuid(30), answer_id: uuid(1), job_id: uuid(1010), observation_id: null, generation: 1,
          source_key: "lav-3", method: "symbol_count", method_version: "banc-1", state: "proposed", x: 0.5, y: 0.25, box: null,
          raw_centre: [120, 340], raw_box: null, raw_frame: "tile:1", source_ref: null, subtype: null, diameter_mm: 32,
          diameter_source: "label", confidence: 0.8, published_at: "2026-11-22T09:00:00+00:00" }] }],
    });
    expect(page).toMatchObject({ total: 3, loaded: 1, nextAfter: uuid(20), geometry: { rotation: 0, plan_file_id: uuid(100) } });
    expect(page.marks[0]).toMatchObject({ origin: "machine", state: "proposed", possibleDuplicates: [uuid(22)],
      others: [{ answerId: uuid(2), state: "proposed" }], proposals: [{ sourceKey: "lav-3", diameterMm: 32, rawCentre: [120, 340] }] });
  });

  it("refuses a document that is not one", () => {
    expect(() => parseTakeoffCountMarkSummary({ ...summaryDocument, state: "counted" })).toThrow(TypeError);
    expect(() => parseTakeoffCountMarksPage({ answer_id: uuid(1), page: 2, revision: 1, total: 0, loaded: 0, next_after: null,
      geometry: { version: 2, view_box: [0, 0, 1, 1], rotation: 0, user_unit: 1, width: 1, height: 1, plan_file_id: uuid(100),
        plan_generation: null }, marks: [] })).toThrow(TypeError);
  });

  it("reads an edit's answer: the new revisions, the marks added by key, the counts", () => {
    const result = parseTakeoffCountMarkEditResult({ replayed: false, command_id: uuid(40), revisions: { [uuid(1)]: 2 },
      added: [{ key: uuid(701), mark_id: uuid(21) }], summaries: { [uuid(1)]: summaryDocument } });
    expect(result).toMatchObject({ replayed: false, revisions: { [uuid(1)]: 2 }, added: [{ key: uuid(701), markId: uuid(21) }] });
    expect(result.summaries[uuid(1)]?.quantity).toBe(4);
  });

  it("names the command's refusals in French, and only those", () => {
    expect(takeoffCountMarkEditRefusal("TAKEOFF_MARKS_REVISION_CONFLICT")).toBe("TAKEOFF_MARKS_REVISION_CONFLICT");
    expect(takeoffCountMarkEditRefusal("TAKEOFF_MARKS_WRITER_REQUIRED")).toBeNull();
    expect(takeoffCountMarkEditRefusal("duplicate key value violates unique constraint")).toBeNull();
    expect(Object.values(TAKEOFF_COUNT_MARK_EDIT_REFUSALS).every((sentence) => !/TAKEOFF|_/.test(sentence))).toBe(true);
  });
});

describe("the count units (the same cases as the database's private.takeoff_count_unit_counts)", () => {
  it("counts pieces, never a length or a surface", () => {
    expect(["u", "U", "Unité", "unités", "pce", "Pièces", "ens", "Ensemble", "lot", "nb"].every(isTakeoffCountUnit)).toBe(true);
    expect(["m2", "m²", "ml", "m", "kg", "", null].some(isTakeoffCountUnit)).toBe(false);
  });
});
