import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { marks } = vi.hoisted(() => ({ marks: { current: null as unknown } }));
vi.mock("@/components/takeoff/count-marks/CountMarksScope", () => ({ useCountMarks: () => marks.current }));

import { ItemDetailPlanAim } from "@/components/takeoff/item-detail/ItemDetailPlanAim";
import type { ItemDetailPlan } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { ItemDetailObservation } from "@/lib/takeoff/item-detail";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";

// What a click on an observation (or a post) brings the plan to: its geometry, its marks, or its page alone. Fictional ids.
const ITEM = "10000000-0000-4000-8000-000000000001";
const JOB = "f0000000-0000-4000-8000-000000000001";
const FILE = "c0000000-0000-4000-8000-000000000001";
const VECTOR = "a0000000-0000-4000-8000-000000000009";
const size = { width: 1000, height: 700 };
let moved = 0;

const observation = (values: Partial<ItemDetailObservation>): ItemDetailObservation => ({ observationId: "obs-1", role: "contribution",
  quantity: 2, unit: "u", page: 2, evidence: null, confidence: null, method: null, takeoffItemId: null, row: null, ...values } as ItemDetailObservation);

function plan(bringOn = vi.fn(), painted = true) {
  return { pageFrame: { page: 2, painted, size }, bringOn, movedAt: () => moved } as unknown as ItemDetailPlan;
}

async function settle() {
  for (let index = 0; index < 5; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const aim = (observationId: string | null) => ({ serial: 1, itemId: ITEM, page: 2, observationId, at: performance.now() });
const contains = (box: { x0: number; y0: number; x1: number; y1: number }, point: { x: number; y: number }) =>
  box.x0 <= point.x && point.x <= box.x1 && box.y0 <= point.y && point.y <= box.y1;

beforeEach(() => {
  marks.current = null;
  moved = 0;
  const metres = pointsToMetres(1, 50);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { job_id: JOB, source_download_url: null, attested_plans: true,
    pages: [{ id: "b0000000-0000-4000-8000-000000000001", plan_file_id: FILE, source_file_name: "plan.pdf", source_page: 2,
      reading: { size_pt: [1000, 700], scale: { status: "verified", denominator: 50, reason: null, calibration: null } },
      items: [{ takeoff_item_id: VECTOR, geometry: { segments_m: [[600 * metres, 300 * metres, 700 * metres, 300 * metres]], polygon_m: null } }] }],
  } }), { status: 200 })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the plan aimed at an observation", () => {
  it("brings a vector observation's geometry into view, outlined", async () => {
    const bringOn = vi.fn();
    render(<ItemDetailPlanAim viewer="lecteur-fictif" aim={aim("obs-1")} itemId={ITEM} plan={plan(bringOn)} jobId={JOB} planFileId={FILE}
      observations={[observation({ vectorItemId: VECTOR, unit: "m" })]} />);
    await settle();
    expect(bringOn).toHaveBeenCalledWith(2, expect.anything(), { outline: true });
    expect(contains(bringOn.mock.calls[0][1], { x: 0.65, y: 300 / 700 })).toBe(true);
  });

  it("brings an observation counted in pieces to the marks that came from it, once its page's marks are read", async () => {
    const bringOn = vi.fn();
    const mark = (x: number, observationId: string | null) => ({ markId: `m${x}`, x, y: 0.5, mark: { box: null,
      proposals: [{ observationId, method: "symbol_vector", x, y: 0.5, box: null }] } });
    marks.current = { status: "loading", page: 2, shown: [] };
    const view = render(<ItemDetailPlanAim viewer="lecteur-fictif" aim={aim("obs-1")} itemId={ITEM} plan={plan(bringOn)} jobId={JOB} planFileId={FILE}
      observations={[observation({ method: "symbol_count" })]} />);
    await settle();
    expect(bringOn).not.toHaveBeenCalled();
    marks.current = { status: "ready", page: 2, shown: [mark(0.2, "obs-1"), mark(0.3, "obs-1"), mark(0.9, "autre")] };
    view.rerender(<ItemDetailPlanAim viewer="lecteur-fictif" aim={aim("obs-1")} itemId={ITEM} plan={plan(bringOn)} jobId={JOB} planFileId={FILE}
      observations={[observation({ method: "symbol_count" })]} />);
    await settle();
    const box = bringOn.mock.calls[0][1];
    expect(contains(box, { x: 0.2, y: 0.5 }) && contains(box, { x: 0.3, y: 0.5 })).toBe(true);
    expect(contains(box, { x: 0.9, y: 0.5 })).toBe(false);
  });

  it("brings an observation counted in pieces to where its boxed mark was moved, not saved yet", async () => {
    const bringOn = vi.fn();
    // Read at (0.2, 0.5) with its symbol's box, moved in this session to (0.7, 0.3).
    const read = { markId: "m1", x: 0.2, y: 0.5, box: [0.19, 0.49, 0.21, 0.51], proposals: [{ observationId: "obs-1" }] };
    marks.current = { status: "ready", page: 2, shown: [{ markId: "m1", x: 0.7, y: 0.3, mark: read }] };
    render(<ItemDetailPlanAim viewer="lecteur-deplace-repere" aim={aim("obs-1")} itemId={ITEM} plan={plan(bringOn)} jobId={JOB}
      planFileId={FILE} observations={[observation({ method: "symbol_count" })]} />);
    await settle();
    const box = bringOn.mock.calls[0][1];
    expect(contains(box, { x: 0.7, y: 0.3 })).toBe(true);
    expect(contains(box, { x: 0.2, y: 0.5 })).toBe(false);
  });

  it("brings a symbol search's mark moved and saved to its new place, by its proposal's box", async () => {
    const bringOn = vi.fn();
    // Found at (0.2, 0.5) by the symbol search, then moved to (0.7, 0.3) and saved: the move cleared the mark's own box and
    // kept its proposal, found at the old place.
    const proposal = { observationId: "obs-1", method: "symbol_vector", x: 0.2, y: 0.5, box: [0.17, 0.47, 0.23, 0.53] };
    const saved = { markId: "m1", x: 0.7, y: 0.3, box: null, proposals: [proposal] };
    marks.current = { status: "ready", page: 2, shown: [{ markId: "m1", x: 0.7, y: 0.3, mark: saved }] };
    render(<ItemDetailPlanAim viewer="lecteur-repere-enregistre" aim={aim("obs-1")} itemId={ITEM} plan={plan(bringOn)} jobId={JOB}
      planFileId={FILE} observations={[observation({ method: "symbol_count" })]} />);
    await settle();
    const box = bringOn.mock.calls[0][1];
    expect(contains(box, { x: 0.7, y: 0.3 })).toBe(true);
    // The symbol's size, not a point's: the proposal's box moved, not a box around the mark.
    expect(box.x1 - box.x0).toBeCloseTo(0.06);
  });

  it("leaves the page as it is for an observation with neither geometry nor mark", async () => {
    const bringOn = vi.fn();
    render(<ItemDetailPlanAim viewer="lecteur-fictif" aim={aim("obs-1")} itemId={ITEM} plan={plan(bringOn)} jobId={JOB} planFileId={FILE}
      observations={[observation({ unit: "m", method: "scaled_measure" })]} />);
    await settle();
    expect(bringOn).not.toHaveBeenCalled();
  });

  it("brings nothing when the member moved the view while the geometry was read", async () => {
    const bringOn = vi.fn();
    const asked = aim("obs-1");
    moved = performance.now() + 1;
    render(<ItemDetailPlanAim viewer="lecteur-deplace" aim={asked} itemId={ITEM} plan={plan(bringOn)} jobId={JOB} planFileId={FILE}
      observations={[observation({ vectorItemId: VECTOR, unit: "m" })]} />);
    await settle();
    moved = 0;
    expect(bringOn).not.toHaveBeenCalled();
  });

  it("still brings an aim whose heavy page took longer than its life to draw", async () => {
    const bringOn = vi.fn();
    const asked = { ...aim("obs-1"), at: performance.now() - 8_000 };
    // The member has not moved the view (the test's clock starts near zero, before the aim).
    moved = -Infinity;
    const observations = [observation({ vectorItemId: VECTOR, unit: "m" })];
    const view = render(<ItemDetailPlanAim viewer="lecteur-lent" aim={asked} itemId={ITEM} plan={plan(bringOn, false)} jobId={JOB}
      planFileId={FILE} observations={observations} />);
    await settle();
    expect(bringOn).not.toHaveBeenCalled();
    view.rerender(<ItemDetailPlanAim viewer="lecteur-lent" aim={asked} itemId={ITEM} plan={plan(bringOn)} jobId={JOB}
      planFileId={FILE} observations={observations} />);
    await settle();
    moved = 0;
    expect(bringOn).toHaveBeenCalledWith(2, expect.anything(), { outline: true });
  });

  it("brings nothing when another plan showing the same page is opened while the geometry was read", async () => {
    const bringOn = vi.fn();
    let release: () => void = () => undefined;
    const answered = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { release = resolve; });
      return answered(...args); });
    const asked = aim("obs-1");
    const observations = [observation({ vectorItemId: VECTOR, unit: "m" })];
    const view = render(<ItemDetailPlanAim viewer="lecteur-autre-plan" aim={asked} itemId={ITEM} plan={plan(bringOn)} jobId={JOB}
      planFileId={FILE} observations={observations} />);
    await settle();
    // The member opens another plan of the reading; it shows the same page number.
    view.rerender(<ItemDetailPlanAim viewer="lecteur-autre-plan" aim={asked} itemId={ITEM} plan={plan(bringOn)} jobId={JOB}
      planFileId="c0000000-0000-4000-8000-000000000002" observations={observations} />);
    await settle();
    release();
    await settle();
    expect(bringOn).not.toHaveBeenCalled();
  });

  it("drops an aim whose page was never drawn while the member waited", async () => {
    const bringOn = vi.fn();
    moved = -Infinity;
    render(<ItemDetailPlanAim viewer="lecteur-parti" aim={{ ...aim("obs-1"), at: performance.now() - 90_000 }} itemId={ITEM}
      plan={plan(bringOn)} jobId={JOB} planFileId={FILE} observations={[observation({ vectorItemId: VECTOR, unit: "m" })]} />);
    await settle();
    moved = 0;
    expect(bringOn).not.toHaveBeenCalled();
  });
  it("leaves a poste's opening to « Surbrillance du poste » when it shows, never an observation the member aimed at", async () => {
    const bringOn = vi.fn();
    const mark = (x: number) => ({ markId: `m${x}`, x, y: 0.5, mark: { box: null,
      proposals: [{ observationId: "obs-1", method: "symbol_vector", x, y: 0.5, box: null }] } });
    marks.current = { status: "ready", page: 2, shown: [mark(0.2), mark(0.3)] };
    const observations = [observation({ method: "symbol_count" })];
    const view = render(<ItemDetailPlanAim viewer="lecteur-surbrillance" aim={aim(null)} itemId={ITEM} plan={plan(bringOn)} jobId={JOB}
      planFileId={FILE} observations={observations} implicitYields />);
    await settle();
    expect(bringOn).not.toHaveBeenCalled();
    view.rerender(<ItemDetailPlanAim viewer="lecteur-surbrillance" aim={{ ...aim("obs-1"), serial: 2 }} itemId={ITEM} plan={plan(bringOn)}
      jobId={JOB} planFileId={FILE} observations={observations} implicitYields />);
    await settle();
    expect(bringOn).toHaveBeenCalledWith(2, expect.anything(), { outline: true });
  });
});
