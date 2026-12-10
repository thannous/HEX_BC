import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { createTakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";
import { loadPreparedPlanSource, parsePreparationSnapshot, assertPreparedUploadBytes } from "@/lib/takeoff/preparation-source-loader";
import { getPreparationPlanSourceVersion, toPreparationPlanSource, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";
import { parseTakeoffJobRow } from "@/lib/takeoff/job-lifecycle";
import { createSupabaseFake, filterValue, takeoffJobRow, M3_PLAN_SET_ID, M3_TENANT_ID, M3_USER_ID } from "@/lib/takeoff/metre-m3.test-utils";
import { rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";

const FILE_ID = "77777777-7777-4777-8777-777777777777";
const digest = (bytes: Uint8Array | ArrayBuffer) => createHash("sha256").update(Buffer.from(bytes as Uint8Array)).digest("hex");

async function fixture() {
  const pdf = await PDFDocument.create();
  pdf.addPage([100, 100]);
  pdf.addPage([200, 200]);
  pdf.addPage([300, 300]);
  const bytes = await pdf.save();
  const file: PreparationPlanFile = {
    id: FILE_ID, plan_set_id: M3_PLAN_SET_ID, file_path: `${M3_TENANT_ID}/plan.pdf`,
    file_name: "Plan fictif R+1.pdf", file_size_bytes: bytes.byteLength,
    file_hash: null, page_count: 3, updated_at: "2026-10-29T00:00:00.000Z", metadata: { revision: "A" },
  };
  const source = { ...toPreparationPlanSource(file), active: true, confirmed: true, pages: [2], content_hash: digest(bytes) };
  const prep = confirmedPreparationFixture().preparation;
  prep.objective = "count";
  prep.sources = [source];
  const snapshot = createTakeoffPreparationSnapshot({ preparation: prep, revision: 2, confirmedAt: "2026-10-29T00:01:00.000Z", confirmedBy: M3_USER_ID });
  const job = parseTakeoffJobRow(takeoffJobRow({ plan_set_id: M3_PLAN_SET_ID, preparation_snapshot: snapshot }));
  const fake = createSupabaseFake({
    tables: { plan_files: (query) => {
      const rows = [file].filter((row) => (filterValue(query, "id") as string[]).includes(row.id));
      return { data: rows, error: null, count: rows.length };
    } },
    storage: { "plan-files": () => ({ data: new Blob([Uint8Array.from(bytes)], { type: "application/pdf" }), error: null }) },
  });
  return { file, bytes, source, snapshot, job, fake };
}

describe("confirmed preparation source loading", () => {
  it("keeps contours on the other pages of the same copy for review of a page-only reading", async () => {
    const f = await fixture();
    const area = { id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: FILE_ID, source_sha256: digest(f.bytes),
      page: 1, label: "Local fictif", mode: "exclude" as const, outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.4, y: 0.9 }) };
    const scoped = createTakeoffPreparationSnapshot({ preparation: f.snapshot.preparation, revision: 3, confirmedBy: M3_USER_ID,
      confirmedAt: f.snapshot.confirmed_at, reviewPlanAreas: [area,
        { ...area, id: "c85115f5-4024-4920-ad2d-241b14a30002", source_sha256: "0".repeat(64) }] });
    const stored = parsePreparationSnapshot(scoped)!;
    expect(stored.review_plan_areas).toEqual([area]);
    expect(stored.preparation.sources[0].pages).toEqual([2]);
    expect(stored.preparation.scope.plan_areas).toBeUndefined();
  });

  it("projects a confirmed scope onto the plan selected by the SQL dispatcher", async () => {
    const f = await fixture();
    const keep = { id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: FILE_ID, source_sha256: digest(f.bytes),
      page: 2, label: "Local fictif", mode: "exclude" as const, outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.4, y: 0.9 }) };
    f.snapshot.preparation.scope.plan_areas = [keep, { ...keep, id: "c85115f5-4024-4920-ad2d-241b14a30002", document_id: M3_PLAN_SET_ID }];
    expect(() => parsePreparationSnapshot(f.snapshot)).toThrow();
    const scoped = parsePreparationSnapshot({ ...f.snapshot, launch_unit: { request_id: M3_TENANT_ID, key: FILE_ID, ordinal: 0 } });
    expect(scoped?.preparation.scope.plan_areas).toEqual([keep]);
    expect(scoped?.review_plan_areas).toBeUndefined();
  });

  it("physically copies only selected pages and retains the original page and document", async () => {
    const f = await fixture();
    const loaded = await loadPreparedPlanSource({ supabase: f.fake.client as never, job: f.job, snapshot: f.snapshot, maxPages: 50 });
    const actual = await PDFDocument.load(loaded.bytes);
    expect(actual.getPageCount()).toBe(1);
    expect(actual.getPage(0).getWidth()).toBe(200);
    expect(loaded.sourcePageNumbersByPage).toEqual([2]);
    expect(loaded.sourceDocumentsByPage).toEqual([{ kind: "plan_file", plan_file_id: FILE_ID }]);
    expect(loaded.sourcePlanFilePageCounts).toEqual([{ filePath: f.file.file_path, pageCount: 3 }]);
    expect(filterValue(f.fake.queries[0], "tenant_id")).toBe(M3_TENANT_ID);
    expect(filterValue(f.fake.queries[0], "id")).toEqual([FILE_ID]);
  });

  it("rejects a source metadata revision before downloading or calling a provider", async () => {
    const f = await fixture();
    f.file.updated_at = "2026-10-29T01:00:00.000Z";
    await expect(loadPreparedPlanSource({ supabase: f.fake.client as never, job: f.job, snapshot: f.snapshot, maxPages: 50 }))
      .rejects.toMatchObject({ status: 409, retryable: false, details: { reason: "PREPARATION_SOURCE_CHANGED" } });
    expect(f.fake.storageCalls).toEqual([]);
  });

  it("detects changed bytes even when path, size, timestamps and a caller hash stay the same", async () => {
    const f = await fixture();
    f.snapshot.preparation.sources[0].content_hash = "0".repeat(64);
    await expect(loadPreparedPlanSource({ supabase: f.fake.client as never, job: f.job, snapshot: f.snapshot, maxPages: 50 }))
      .rejects.toMatchObject({ status: 409, details: { reason: "PREPARATION_SOURCE_CHANGED" } });
  });

  it("rejects a disappeared source and a selected page that does not exist", async () => {
    const f = await fixture();
    f.source.document_id = "88888888-8888-4888-8888-888888888888";
    f.snapshot.preparation.sources[0].document_id = f.source.document_id;
    await expect(loadPreparedPlanSource({ supabase: f.fake.client as never, job: f.job, snapshot: f.snapshot, maxPages: 50 }))
      .rejects.toMatchObject({ status: 409 });
    f.snapshot.preparation.sources[0].document_id = FILE_ID;
    f.snapshot.preparation.sources[0].pages = [4];
    await expect(loadPreparedPlanSource({ supabase: f.fake.client as never, job: f.job, snapshot: f.snapshot, maxPages: 50 }))
      .rejects.toMatchObject({ status: 409 });
  });

  // A truncated file loads, then fails when its pages are counted: a plan the worker cannot open, never an unexpected error.
  it("fails a truncated plan as a corrupt PDF before any provider call", async () => {
    const f = await fixture();
    const truncated = Buffer.from("%PDF-1.4 plan tronque");
    f.file.file_size_bytes = truncated.byteLength;
    f.snapshot.preparation.sources[0].source_version = getPreparationPlanSourceVersion(f.file);
    f.snapshot.preparation.sources[0].content_hash = digest(truncated);
    const fake = createSupabaseFake({
      tables: { plan_files: () => ({ data: [f.file], error: null, count: 1 }) },
      storage: { "plan-files": () => ({ data: new Blob([Uint8Array.from(truncated)]), error: null }) },
    });
    await expect(loadPreparedPlanSource({ supabase: fake.client as never, job: f.job, snapshot: f.snapshot, maxPages: 50 }))
      .rejects.toMatchObject({ code: "TAKEOFF_PDF_CORRUPTED", retryable: false });
  });

  it("retains legacy null snapshots while malformed or incomplete new snapshots fail closed", () => {
    expect(parsePreparationSnapshot(null)).toBeNull();
    expect(parsePreparationSnapshot(undefined)).toBeNull();
    const snapshot = confirmedPreparationFixture();
    snapshot.preparation.conventions.confirmed = false;
    expect(() => parsePreparationSnapshot(snapshot)).toThrow();
  });

  it("binds uploaded bytes to the confirmed content identity", async () => {
    const f = await fixture();
    f.snapshot.preparation.sources = [{ ...f.source, document_id: `upload:${digest(f.bytes)}`, plan_set_id: null, file_path: null }];
    expect(() => assertPreparedUploadBytes(f.job, f.snapshot, Uint8Array.from(f.bytes).buffer)).not.toThrow();
    expect(() => assertPreparedUploadBytes(f.job, f.snapshot, new ArrayBuffer(4))).toThrow();
  });
});
