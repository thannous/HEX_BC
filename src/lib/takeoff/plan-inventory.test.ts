import { expect, it } from "vitest";
import { describePlanPages, groupPlanCopies, incompatibleCopies } from "./plan-inventory";
import { acceptTakeoffPageTriage, takeoffPageTriageSchema } from "./page-triage";
import { drawingPageKind } from "./drawing-view";
import { confirmedPreparationFixture } from "./preparation.test-utils";

const sample = { id:"1", setId:"a", name:"P-201.pdf", revision:"B", verified:"a".repeat(64),
  roles:["Mesure"], manual:false, uncertain:false };

it("groups verified content while keeping every origin, revision and unverified file", () => {
  const groups = groupPlanCopies([sample, { ...sample,id:"2",setId:"b",name:"Autre nom.pdf" },
    { ...sample,id:"3",revision:"C" }, { ...sample,id:"4",verified:"b".repeat(64) },
    { ...sample,id:"5",verified:null }, { ...sample,id:"6",verified:null }]);
  expect(groups).toHaveLength(5);
  expect(groups[0].copies.map(item => item.setId)).toEqual(["a","b"]);
});

it("respects the selected pages, the role per frame and a manual override", () => {
  const plan = confirmedPreparationFixture().preparation.sources[0];
  plan.pages = [2,3];
  plan.drawing_view = {kind:"mixte",pages:[{page:2,kind:"synoptique"},{page:3,kind:"implantation"}]};
  expect(describePlanPages(plan).roles).toEqual(["p. 2 · Recoupement · Synoptique","p. 3 · Mesure · Plan d’implantation"]);
  plan.drawing_view = {kind:"coupe",manual:true};
  expect(describePlanPages(plan).roles.join()).toContain("Recoupement");
  const frame = {bounds:{x0:1,y0:1,x1:100,y1:100},include:false,ratio:10};
  plan.content_hash = sample.verified;
  plan.drawing_view.scaleSheets = {sha256: sample.verified, sheets:[{page:2,width:400,height:400,zones:[frame]}]};
  expect(describePlanPages(plan).roles[0]).toContain("0/1 cadres retenus · 1:10");
  frame.include = true;
  expect(describePlanPages(plan).roles[0]).toContain("Recoupement");
  plan.drawing_view.kind = "mixte";
  expect(describePlanPages(plan).roles[0]).toContain("Mesure par zone");
  plan.content_hash = null;
  expect(describePlanPages(plan).uncertain).toBe(true);
  plan.content_hash = "b".repeat(64);
  expect(describePlanPages(plan).uncertain).toBe(true);
});

it("respects an accepted detail and never reopens an excluded page via another copy", () => {
  const plan = confirmedPreparationFixture().preparation.sources[0];
  plan.document_name = "Plan RDC.pdf";
  plan.page_count = 2;
  plan.pages = [];
  plan.page_triage = takeoffPageTriageSchema.parse({
    source_version: plan.source_version, page_count: 2, questions_fingerprint: sample.verified, model: "fixture",
    prompt_version: "test", usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    generated_at: "2026-12-14T10:00:00Z", accepted: false,
    pages: ["detail", "facade"].map((type, i) => ({ page: i + 1, type, status: "proposed", request_fingerprint: null,
      confidence: 1, level: null, zone: null, reason: null, proposal: i ? "exclude" : "keep" })),
  });
  const retained = acceptTakeoffPageTriage(plan);
  expect(retained.pages).toEqual([1]);
  expect(drawingPageKind(retained, 1)).toBe("detail");
  expect(describePlanPages(retained).roles).toEqual(["p. 1 · Recoupement · Plan de détail"]);
  expect(incompatibleCopies(retained, plan)).toBe(true);
  expect(incompatibleCopies(plan, retained)).toBe(true);
});

it("does not mistake proposed page roles for manual decisions", () => {
  const plan = confirmedPreparationFixture().preparation.sources[0];
  plan.drawing_view = { kind: "mixte", pages: [{ page: 1, kind: "implantation" }] };
  expect(incompatibleCopies(plan, { ...plan, document_name: "Synoptique EF.pdf", drawing_view: undefined })).toBe(true);
});
