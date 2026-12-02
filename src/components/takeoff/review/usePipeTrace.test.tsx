import type { PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { createPipeTraceIndex } from "@/lib/takeoff/vectors/pipe-trace";
import { resolveValidatedPipePath } from "./validated-pipe-path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePipeTrace } from "./usePipeTrace";
import { takeoffVectorReadingResponseSchema } from "@/lib/takeoff/vectors/read-contracts";

const jobId = "fe0cd4c2-4817-46bc-85ca-922040e382d7";
const pageId = "44eb5dfe-8cd2-44d7-9328-9893996b8ebd";
const hash = "a".repeat(64);
const hidden = new Set<string>();
const pointsPerMetre = 72 * 1000 / (25.4 * 50);
const pick = { x: 2 * pointsPerMetre, y: pointsPerMetre };
const [page] = takeoffVectorReadingResponseSchema.parse({
  job_id: jobId, source_download_url: null, pages: [{ id: pageId, plan_file_id: "7fc921aa-62b9-4e29-9264-c9bc561ca484",
    source_page: 1, source_file_name: "Atelier B", pipe_trace_sheet: { name: "Atelier", index: "B", source_sha256: hash,
      revision: hash, retained: true, scale_usable: true, can_validate: true },
    reading: { schema_version: 1, reading_version: 19, mode: "layers", size_pt: [800, 600], rotate: 0,
      location: { zone: null, level: null, source: null }, scale: { status: "verified", reason: null, denominator: 50, cartouche: null,
        format: { cartouche: null, page_mm: [282, 212], matches: null }, cotes: [], calibration: null },
      legend: [], detection: null, groups: [], groups_total: 0, labels: null, surfaces: [] },
    items: [{ takeoff_item_id: "22ef49c9-a737-4302-95e0-3bccdf779d11", geometry: {
      schema_version: 1, kind: "network", network: "EF", material: "per", dn: 16, zone: null, level: null,
      groups: [], segments_m: [[1, 1, 4, 1]], polygon_m: null, length_m: 3, area_m2: null, transform: null } }] }],
}).pages;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("preserves the new draft when a validation returns after leaving and reopening the same page", async () => {
  let failed!: (answer: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => init.method === "POST"
    ? new Promise<Response>(resolve => { failed = resolve; })
    : Response.json({ ok: true, data: { receipts: [], next_cursor: null } })));
  const other = { ...page, id: "51713b99-ad74-437d-ad96-e68038980bb1" };
  const { result, rerender } = renderHook(({ selected }) => usePipeTrace(jobId, selected, hidden), { initialProps: { selected: page } });
  act(() => result.current.start());
  act(() => result.current.point(pick, 0.1 * pointsPerMetre));
  act(() => result.current.reason("Premier parcours"));
  let writing!: Promise<void>;
  act(() => { writing = result.current.save(async () => hash); });
  await waitFor(() => expect(typeof failed).toBe("function"));
  rerender({ selected: other });
  rerender({ selected: page });
  act(() => result.current.start());
  act(() => result.current.point(pick, 0.1 * pointsPerMetre));
  act(() => result.current.reason("Nouveau parcours"));
  await act(async () => { failed(Response.json({ ok: false, error: { message: "Ancienne lecture" } }, { status: 409 })); await writing; });
  expect(result.current.draft?.reason).toBe("Nouveau parcours");
  expect(result.current.error).toBe("");
});

it("retrouve le segment validé uniquement sur la page, la révision et les octets du PDF attestés", () => {
  const index = createPipeTraceIndex(page.items);
  const route = index.trace(index.segments[0].id)!;
  const receipt: PipeTraceReceipt = {
    id: pageId, created_by: jobId, created_at: "2026-01-01", reason: "Axe contrôlé",
    network: "EF", page_id: page.id, source_page: page.source_page, plan_file_id: page.plan_file_id!,
    source_sha256: hash, revision: hash, source_name: "Atelier", source_index: "B",
    scale: { status: "verified", denominator: 50 }, length_m: route.length_m,
    choices: route.appliedChoices, seed_id: route.segments[0].id,
    segments: route.segments.map(axis => ({ ...axis, segment_m: [...axis.segment_m] })),
  };
  expect(resolveValidatedPipePath(page, receipt, hash)?.map(axis => axis.segment_m)).toEqual([[1, 1, 4, 1]]);
  expect(resolveValidatedPipePath(page, { ...receipt, source_page: 2 }, hash)).toBeNull();
  expect(resolveValidatedPipePath(page, { ...receipt, revision: "b".repeat(64) }, hash)).toBeNull();
  expect(resolveValidatedPipePath(page, receipt, "c".repeat(64))).toBeNull();
  expect(resolveValidatedPipePath(page, { ...receipt, segments: [{ ...receipt.segments[0], segment_m: [1, 1, 1, 4] }] }, hash)).toBeNull();
});
