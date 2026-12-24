import { describe, expect, it } from "vitest";

import { createEmptyTakeoffPreparation, evaluateTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { scaleBook, type ZoneBook } from "@/lib/takeoff/sheet-zones";
import type { DownloadedTakeoffFile } from "@/lib/takeoff/source-loader";
import { pageLeftOut } from "./page-eligibility";
import { sheet } from "./review-questions.test-utils";
import { readTakeoffVectorPages } from "./worker-server";

// The pages of a plan its drawing is not read on. The table was written against the worker as it was, before its rules moved
// to page-eligibility.ts: what it reads of each case is the same since.

const PLAN = "plan-fictif-1", OTHER_BYTES = "f".repeat(64);
const bytes = new TextEncoder().encode("%PDF fictif"), SHA256 = sha256Hex(bytes);

type Case = {
  fileName?: string;
  source?: Partial<TakeoffPreparationSource> | null;
  /** The page of a contour, and the plan it is on. */
  contour?: { page: number; on?: string };
  method?: "automatic" | "item_list";
  /** Why each of the two pages is left out, in order. */
  left: [Left, Left];
};
type Left = ReturnType<typeof pageLeftOut>;

const frame = (include = true) => ({ bounds: { x0: 20, y0: 20, x1: 700, y1: 700 }, ratio: 50, include,
  ...(include && { reference: { from: { x: 100, y: 100 }, to: { x: 383.4645669, y: 100 }, metres: 5 } }) });
const book = (sha256: string, reading?: "combined", page = 1): ZoneBook => (
  { sha256, sheets: [{ page, width: 1000, height: 800, zones: [frame(!reading)], ...(reading && { reading }) }] });
const triage = (type: "coupe" | "reseau", accepted: boolean): TakeoffPreparationSource["page_triage"] => ({
  source_version: "v1", page_count: 1, questions_fingerprint: OTHER_BYTES, model: "fictif", prompt_version: "1", accepted,
  usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, generated_at: "2026-11-04T10:00:00.000Z",
  pages: [{ page: 1, request_fingerprint: null, type, level: null, zone: null, confidence: 0.9, proposal: "keep", status: "proposed", reason: null }],
});

const CASES: Record<string, Case> = {
  "a plan without a preparation": { left: [null, null] },
  "a section without a preparation": { fileName: "Coupe A-A.pdf", left: ["supporting_view", "supporting_view"] },
  "a schematic without a preparation": { fileName: "Schéma de principe.pdf", left: ["supporting_view", "supporting_view"] },
  "a preparation that does not know the plan": { fileName: "Coupe A-A.pdf", source: null, left: ["supporting_view", "supporting_view"] },
  "a plan of the preparation": { source: {}, left: [null, null] },
  "a plan kept as a reference": { source: { plan_scope: "reference" }, left: ["reference", "reference"] },
  "a reference no longer retained": { source: { plan_scope: "reference", active: false, confirmed: false }, left: ["reference", "reference"] },
  "a reference with a contour": { source: { plan_scope: "reference" }, contour: { page: 1 }, method: "automatic", left: ["reference", "reference"] },
  "a contour, read automatically": { source: { plan_scope: "zone" }, contour: { page: 2 }, method: "automatic", left: [null, "contour"] },
  "a contour, read against a list": { source: { plan_scope: "zone" }, contour: { page: 2 }, method: "item_list", left: [null, null] },
  "a contour without a method": { source: { plan_scope: "zone" }, contour: { page: 2 }, left: [null, null] },
  "a contour on another plan": { source: {}, contour: { page: 2, on: "plan-fictif-2" }, method: "automatic", left: [null, null] },
  "scales confirmed on these bytes": { source: { view_scales: book(SHA256) }, left: [null, null] },
  "scales of the dossier on these bytes": { source: { drawing_view: { kind: "implantation", scaleSheets: book(SHA256) } }, left: [null, null] },
  "several views of one work in a frame": { source: { view_scales: book(SHA256, "combined") }, left: ["scale", null] },
  "scales confirmed on another file": { source: { view_scales: book(OTHER_BYTES), content_hash: OTHER_BYTES }, left: ["scale", null] },
  "scales of a file the plan no longer is": { source: { view_scales: book(SHA256), content_hash: OTHER_BYTES }, left: ["scale", null] },
  "scales of a plan without a sealed file": { source: { view_scales: book(SHA256), content_hash: null }, left: ["scale", null] },
  "wrong scales of a plan not retained": { source: { view_scales: book(OTHER_BYTES), active: false }, left: [null, null] },
  "wrong scales of a plan not confirmed": { source: { view_scales: book(OTHER_BYTES), confirmed: false }, left: [null, null] },
  "wrong scales under a contour": { source: { view_scales: book(OTHER_BYTES) }, contour: { page: 1 }, method: "automatic", left: ["contour", null] },
  "several views, one sheet with its scales": { source: { drawing_view: { kind: "mixte" }, view_scales: book(SHA256) }, left: [null, "supporting_view"] },
  "a section with its scales": { source: { drawing_view: { kind: "coupe" }, view_scales: book(SHA256) }, left: ["supporting_view", "supporting_view"] },
  "a page a member called a detail": { source: { reviewed_views: [{ page: 2, kind: "detail" }] }, left: [null, "supporting_view"] },
  "a page an accepted sort calls a section": { source: { page_triage: triage("coupe", true) }, left: ["supporting_view", null] },
  "a page a sort not accepted calls a section": { source: { page_triage: triage("coupe", false) }, left: [null, null] },
};

function prepared({ source, contour, method }: Case): { preparation?: TakeoffPreparation; plan?: TakeoffPreparationSource } {
  if (source === undefined) return {};
  const preparation = createEmptyTakeoffPreparation();
  const plan = source === null ? undefined : takeoffPreparationSourceSchema.parse({ kind: "plan", document_id: PLAN, document_name: "Niveau fictif.pdf", revision: null, source_version: "v1",
    pages: [], active: true, confirmed: true, content_hash: SHA256, ...source });
  if (plan) preparation.sources = [plan];
  if (method) preparation.measurement_method = { kind: method, list_revision: 1 };
  if (contour) preparation.scope.plan_areas = [{ id: crypto.randomUUID(), document_id: contour.on ?? PLAN, source_sha256: SHA256, page: contour.page, label: "Zone", mode: "include",
    outline: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }, { x: 0.4, y: 0.4 }] }];
  return { preparation, plan };
}

describe.each(Object.entries(CASES))("%s", (_, one) => {
  const { fileName = "Niveau fictif.pdf", left } = one, { preparation, plan } = prepared(one);

  it("is read by the worker on its other pages only", async () => {
    const source: DownloadedTakeoffFile = { fileName, mimeType: "application/pdf", bytes: new ArrayBuffer(4),
      originalPdfSources: [{ document: { kind: "plan_file", plan_file_id: PLAN }, fileName, bytes: Uint8Array.from(bytes).buffer, pages: [1, 2] }],
      ...(preparation && { preparationSnapshot: { schema_version: 1, preparation_revision: 1, confirmed_at: "2026-11-04T10:00:00.000Z", confirmed_by: crypto.randomUUID(),
        preparation, readiness: evaluateTakeoffPreparation(preparation) } }) };
    const read: number[] = [];
    const outcomes = await readTakeoffVectorPages(source, { extract: async (_bytes, page) => { read.push(page); return { ...sheet([]), page }; } });
    expect(read).toEqual([1, 2].filter((page) => left[page - 1] === null));
    // Nothing is said of a page left out: it is neither a failure nor a page past the job's share.
    expect(outcomes.map(({ page, error, unreadPages }) => ({ page, error, unreadPages }))).toEqual(read.map((page) => ({ page, error: null, unreadPages: undefined })));
  });

  it("says why", () => {
    const book = plan?.active && plan.confirmed ? scaleBook(plan) : undefined;
    expect([1, 2].map((page) => pageLeftOut({ preparation, plan, documentId: PLAN, fileName, page, sheet: book?.sheets.find((one) => one.page === page),
      matchesPdf: book?.sha256 === SHA256 && plan?.content_hash === SHA256 }))).toEqual(left);
  });
});
