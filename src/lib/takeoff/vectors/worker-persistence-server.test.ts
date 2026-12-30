import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CONFIDENCE_RULE_VERSION } from "@/lib/takeoff/confidence-doubts";
import { jsonbTextBytes } from "@/lib/takeoff/rules/jsonb-size";
import { PageAnchorsSchema, type PageAnchors } from "@/lib/takeoff/rules/registration";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { buildTakeoffVectorPersistence, storableVectorOutcomes } from "@/lib/takeoff/vectors/worker-persistence-server";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS } from "@/lib/takeoff/hypothesis";
import { AIR_DUCT_EXCLUSION_REASON, isAirDuctEvidence, isUnselectedVectorReading, VECTOR_ITEM_EXCLUSION_REASON } from "@/lib/takeoff/vectors/alternatives";
import { AIR_DUCT_CATEGORY } from "@/lib/takeoff/vectors/items";

// TI-677 (Codex #160, thread 4467830243), prerequisite of MERGEONE_TAKEOFF_RULES=1: the page row was inserted with
// anchors over the 262,144-byte check of takeoff_vector_pages.rule_anchors; the insert failed and the processor
// discarded the job's whole vector reading. Ways it still fails, written before the fix (fictional values):
// - anchors over the bound reach the insert as they are;
// - anchors that cannot be stored at all (a NUL) fail the page instead of leaving it without anchors (unregistered).

const ANCHORS_MAX_BYTES = 262_144;
const JOB = { id: "9f000000-0000-4000-8000-000000000001", tenant_id: "9f000000-0000-4000-8000-000000000002" };

function outcome(anchors: PageAnchors) {
  return { document: { kind: "job_upload" as const, job_id: JOB.id }, fileName: "plan-fictif.pdf", page: 1,
    record: {} as VectorPageRecord, items: [], error: null, anchors };
}

const previous = process.env.MERGEONE_TAKEOFF_RULES;
beforeEach(() => {
  process.env.MERGEONE_TAKEOFF_RULES = "1";
});
afterEach(() => {
  if (previous === undefined) delete process.env.MERGEONE_TAKEOFF_RULES;
  else process.env.MERGEONE_TAKEOFF_RULES = previous;
});

describe("registration anchors written with the page", () => {
  it("bounds anchors over 256 KiB before the insert, so that the page and its reading are kept", () => {
    const anchors: PageAnchors = { version: 1,
      texts: Array.from({ length: 1500 }, (_, index): [string, number, number] => [`${"管".repeat(74)}${String(index).padStart(6, "0")}`, index, 1]),
      lines: Array.from({ length: 1500 }, (_, index): [number, number, number, number] => [index, 0, index, 1.764]) };
    const payload = buildTakeoffVectorPersistence([outcome(anchors)], []);
    expect(payload.pages).toHaveLength(1);
    expect(payload.items).toHaveLength(0);
    const inserted = payload.pages[0];
    expect(Buffer.byteLength(JSON.stringify(inserted.rule_anchors ?? null))).toBeLessThanOrEqual(ANCHORS_MAX_BYTES);
    expect(jsonbTextBytes(inserted.rule_anchors ?? null)).toBeLessThanOrEqual(ANCHORS_MAX_BYTES);
    expect(PageAnchorsSchema.parse(inserted.rule_anchors).lines).toHaveLength(1500);
  });

  it("drops a text the database cannot store instead of failing the page", () => {
    const anchors: PageAnchors = { version: 1, texts: [["Salle\u0000 101", 1, 1], ["Bureau 102", 2, 2]], lines: [[0, 0, 0, 2]] };
    const payload = buildTakeoffVectorPersistence([outcome(anchors)], []);
    expect(payload.pages).toHaveLength(1);
    expect(payload.items).toHaveLength(0);
    const inserted = payload.pages[0];
    expect(PageAnchorsSchema.parse(inserted.rule_anchors).texts).toEqual([["Bureau 102", 2, 2]]);
  });
});

// TI-682 (D11): an hypothesis arrives excluded, yet the source selection (TI-681) still reads it as the alternative
// reading of its page. Way it fails: read as excluded, the hypothesis is never paired with the measure of the same
// identity; included later beside it, both readings of the page reach the estimate with nothing to refuse them.
describe("source selection with an hypothesis that arrived excluded", () => {
  it("leaves unconfirmed extents excluded even when the page itself is fully readable", () => {
    const record = { location: null, mode: "layers", to_review: 0, scale: { status: "verified" },
      labels: { incomplete: 0 } } as unknown as VectorPageRecord;
    const payload = buildTakeoffVectorPersistence([{
      document: { kind: "job_upload", job_id: JOB.id }, fileName: "waste-detail.pdf", page: 1, record, error: null,
      items: [{
        reviewExtent: true, doubts: ["DN_NOT_READ", "MATERIAL_NOT_READ"],
        item: { designation: "EU · Tracé hors des faces mesurées, à vérifier", quantity: 0.4, unit: "ml",
          confidence: 0.5, evidence: "Raccord", category: "réseau" },
        geometry: { kind: "network", network: "EU", material: null, dn: null, segments_m: [[0, 0, 0.4, 0]] },
      } as never],
    }], [], { arrivalPolicy: true });
    expect(payload.items[0].is_excluded).toBe(true);
    expect(payload.items[0].metadata).toMatchObject({ arrival_evidence: false, quantity_source: { exploitable: false } });
    expect(payload.choices.filter(choice => !choice.excluded)).toEqual([]);
  });

  it("pairs the comparable measure with the hypothesis while preserving geometry identity", () => {
    const source = { kind: "job_upload" as const, job_id: JOB.id };
    const estimate = {
      id: "9f000000-0000-4000-8000-0000000000a1", designation: "EF cuivre DN 22",
      unit: "ml", source_file_name: "plan-fictif.pdf", source_page: 1,
      quantity: 60, is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated,
      metadata: { quantity_nature: "estimated", source_document: source },
    };
    const record = { location: null, mode: "layers", to_review: 0, scale: { status: "verified" },
      labels: { incomplete: 0 } } as unknown as VectorPageRecord;
    const payload = buildTakeoffVectorPersistence([{
      document: source, fileName: "plan-fictif.pdf", page: 1, record, error: null,
      items: [{
        item: { designation: "EF cuivre DN 22", quantity: 58, unit: "ml", confidence: 0.9,
          evidence: "Lecture vectorielle", category: "réseau (lecture vectorielle)" }, doubts: [],
        geometry: { kind: "network", network: "EF", material: "cuivre", dn: 22 },
      } as never],
    }], [estimate]);

    expect(payload.pages).toHaveLength(1);
    expect(payload.items).toHaveLength(1);
    expect(payload.geometries).toMatchObject([{
      takeoff_item_id: payload.items[0].id, vector_page_id: payload.pages[0].id, geometry: { kind: "network" },
    }]);
    expect(payload.choices).toHaveLength(2);
    expect(payload.choices).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: estimate.id, origin: "model", excluded: true }),
      expect.objectContaining({ id: payload.items[0].id, origin: "vector", excluded: false }),
    ]));
    expect(payload.choices[0].comparison).toMatchObject({ vector_quantity: 58, model_quantity: 60, delta: -2 });
  });
});

// TI-704 (what stays in review): a network a geometric rule classed (same colour, band, propagation) is measured, yet a
// rule gave a family to a pipe outside the list on a held-out fictional draw (4/12/2026). Way it fails: the line arrives
// selected like one the plan names, and its length reaches the estimate with no one having looked at it.
describe("arrival of a line whose network a rule or a model classed", () => {
  const record = { location: null, mode: "layers", to_review: 0, scale: { status: "verified" },
    labels: { incomplete: 0 } } as unknown as VectorPageRecord;
  const arrival = (doubts: string[], dismissed?: number, marked?: NetworkCode[]) => buildTakeoffVectorPersistence([{
    document: { kind: "job_upload", job_id: JOB.id }, fileName: "plan-fictif.pdf", page: 1, record, error: null, dismissed, marked,
    items: [{
      doubts,
      item: { designation: "ECS cuivre DN 16", quantity: 17, unit: "ml", confidence: 0.9, evidence: "Lecture vectorielle",
        category: "réseau (lecture vectorielle)" },
      geometry: { kind: "network", network: "ECS", material: "cuivre", dn: 16, segments_m: [[0, 0, 17, 0]] },
    } as never],
  }], [], { arrivalPolicy: true }).items[0].metadata;

  it("selects at arrival a readable line the plan names, never one that holds its class from a rule or a model", () => {
    expect(arrival([])).toMatchObject({ arrival_evidence: true, quantity_source: { exploitable: true } });
    expect(arrival(["SCALE_NOT_CHECKED", "DASHED_STROKE"])).toMatchObject({ arrival_evidence: true });
    // A branch that took the DN of the pipe it leaves is retained: the estimator confirms it (TI-788).
    expect(arrival(["DN_INHERITED_AT_BRANCH"])).toMatchObject({ arrival_evidence: false, confidence: { doubts: ["DN_INHERITED_AT_BRANCH"] } });
    for (const doubt of ["CLASS_FROM_RULE", "CLASS_FROM_MODEL", "CLASS_FROM_MEMBER"]) {
      expect(arrival([doubt])).toMatchObject({ arrival_evidence: false, quantity_source: { exploitable: true },
        confidence: { doubts: [doubt] } });
    }
  });

  it("does not take a sheet as read whole when a member's « Ne pas compter » alone left nothing undecided", () => {
    expect(arrival([], 1)).toMatchObject({ arrival_evidence: false, quantity_source: { exploitable: false } });
  });

  it("holds back only the lines of the network the plan says is there already, not the whole sheet", () => {
    expect(arrival([], undefined, ["ECS"])).toMatchObject({ arrival_evidence: false, quantity_source: { exploitable: false } });
    expect(arrival([], undefined, ["EU", "EF"])).toMatchObject({ arrival_evidence: true, quantity_source: { exploitable: true } });
  });
});

// TI-749: the doubts travel with the line. Ways they could be lost: the row keeps its confidence without the doubts
// that set it, keeps only the retained ones (the bench counts the others too), or loses the rule version that read them;
// or the database's checks of the row leave it out with them.
describe("the doubts of a vector line written with it", () => {
  it("records every doubt of the line, retained or not, with the rule version, in a row the database stores", () => {
    const record = { location: { zone: null, level: null, source: null }, mode: "layers", to_review: 0, scale: { status: "verified" },
      labels: { incomplete: 0 } } as unknown as VectorPageRecord;
    const page = {
      document: { kind: "job_upload" as const, job_id: JOB.id }, fileName: "plan-fictif.pdf", page: 1, record, error: null,
      items: [{
        item: { designation: "EF cuivre DN 22", quantity: 12, unit: "ml", confidence: 0.5, evidence: "Lecture vectorielle",
          category: "réseau (lecture vectorielle)" },
        doubts: ["NETWORK_PARTLY_UNSIZED" as const, "DN_FROM_NEIGHBOUR_ONLY" as const],
        geometry: { schema_version: 1 as const, kind: "network" as const, network: "EF" as const, material: "cuivre" as const, dn: 22, zone: null,
          level: null, groups: [], segments_m: [[0, 0, 12, 0] as [number, number, number, number]], polygon_m: null, length_m: 12, area_m2: null,
          transform: null },
      }],
    };
    const payload = buildTakeoffVectorPersistence([page], []);
    expect(payload.items[0].metadata.confidence).toEqual({ rule_version: CONFIDENCE_RULE_VERSION, doubts: ["NETWORK_PARTLY_UNSIZED", "DN_FROM_NEIGHBOUR_ONLY"] });
    expect(storableVectorOutcomes([page])).toEqual({ outcomes: [page], leftOut: [] });
  });
});

// Air ducts, lot 1: a duct's length is written as evidence. Ways it could reach a poste or an estimate: selected at
// arrival (exploitable), offered as a vector alternative to include, or read by the rules as a pipe.
describe("an air duct's length written as evidence only", () => {
  const record = { location: null, mode: "layers", to_review: 0, scale: { status: "verified" }, labels: { incomplete: 0 } } as unknown as VectorPageRecord;
  const line = (network: "AS" | "EF", designation: string, category: string) => ({
    doubts: network === "AS" ? ["AIR_DUCT_EVIDENCE"] : [],
    item: { designation, quantity: 12, unit: "ml", confidence: 0.5, evidence: "Lecture vectorielle", category },
    geometry: { schema_version: 1, kind: "network", network, material: "acier-galvanise", dn: 400, zone: null, level: null, groups: [],
      segments_m: [[0, 0, 12, 0]], polygon_m: null, length_m: 12, area_m2: null, transform: null },
  } as never);
  const written = () => buildTakeoffVectorPersistence([{ document: { kind: "job_upload", job_id: JOB.id }, fileName: "plan-fictif.pdf", page: 1,
    record, error: null, items: [line("AS", "AS acier galvanisé 400x200", AIR_DUCT_CATEGORY), line("EF", "EF acier galvanisé DN 400", "réseau (lecture vectorielle)")] }],
  [], { arrivalPolicy: true }).items;

  it("is never exploitable nor read by the rules, and is excluded for its own reason, never as an alternative", () => {
    const [duct, pipe] = written();
    expect(duct).toMatchObject({ is_excluded: true, exclusion_reason: AIR_DUCT_EXCLUSION_REASON,
      metadata: { arrival_evidence: false, quantity_source: { exploitable: false } } });
    expect(duct.metadata.rule_inputs).toBeUndefined();
    expect(isAirDuctEvidence(duct)).toBe(true);
    expect(isUnselectedVectorReading(duct)).toBe(false);
    expect(pipe).toMatchObject({ is_excluded: true, exclusion_reason: VECTOR_ITEM_EXCLUSION_REASON });
    expect(pipe.metadata.rule_inputs).toBeDefined();
    expect(isAirDuctEvidence(pipe)).toBe(false);
  });
});
