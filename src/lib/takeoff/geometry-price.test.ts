import { expect, it } from "vitest";
import { activeTraceContribution, priceableTraces } from "./geometry-price";
import { metreDxfFixture } from "./metre-dxf.test-utils";

it("allocates the published net to bound contours with exact thousandths, including a cut in two", () => {
  const item = metreDxfFixture().items[2],
    report = item.surface_deductions!;
  const surface = (width: number, split: boolean) => ({
    ...item,
    dxf_label: undefined,
    geometry: { ...item.geometry, area_m2: 12, polygon_m: [0, 0, width, 0, width, 4, 0, 4] },
    surface_deductions: {
      ...report,
      gross_m2: 12,
      net_m2: 11,
      deducted_m2: 1,
      zones: [
        {
          ...report.zones[0],
          outline: split
            ? ([
                [1, 0],
                [1.25, 0],
                [1.25, 4],
                [1, 4],
              ] as [number, number][])
            : ([
                [1, 1],
                [2, 1],
                [2, 2],
                [1, 2],
              ] as [number, number][]),
        },
      ],
    },
  });
  for (const width of [2.999, 3.001])
    expect(priceableTraces(surface(width, false), "Sol")[0].quantity).toBe(11);
  const parts = priceableTraces(surface(3.001, true), "Sol");
  expect(parts).toHaveLength(2);
  expect(parts.reduce((sum, p) => sum + Math.round(p.quantity * 1000), 0)).toBe(11000);
});
it("deducts a bound model contribution from its live send, including a DPGF target without a source job", () => {
  const [job, geometry, contribution, send] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const line = {
    source_job_id: null,
    quantity: 120,
    source_metadata: { takeoff_item_send: { version: 1 } },
  };
  const live = { id: send, quantity: 94, takeoff_item_ids: [contribution] };
  expect(activeTraceContribution(line, geometry, job, live)).toBeNull();
  expect(activeTraceContribution(line, contribution, job)).toBeNull();
  expect(activeTraceContribution(line, contribution, job, live)).toEqual({
    quantity: 94,
    gross: 94,
    ids: new Set([contribution]),
  });
  expect(activeTraceContribution({ ...line, quantity: 40 }, contribution, job, live)?.quantity).toBe(40);
});
it("limits deductions to the active contribution of the selected job after merging two jobs", () => {
  const [a, b, partA, partB] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const line = {
    source_job_id: b,
    quantity: 8,
    source_metadata: {
      takeoff_contributions: {
        job_id: b,
        item_ids: [partA, partB],
        parts: [
          { job_id: a, takeoff_item_ids: [partA], quantity: 3 },
          { job_id: b, takeoff_item_ids: [partB], quantity: 5 },
        ],
      },
    },
  };
  expect(activeTraceContribution(line, partA, a)?.quantity).toBe(3);
  expect(activeTraceContribution(line, partB, a)).toBeNull();
  expect(activeTraceContribution({ ...line, source_job_id: crypto.randomUUID() }, partA, a)).toBeNull();
});

it("preserves the measured part of an older DPGF job when a different job sends to that line", () => {
  const [a, b, x, y] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const line = {
    source_job_id: a,
    quantity: 19,
    source_metadata: {
      takeoff_item_send: { version: 1, breakdown: "dpgf" },
      takeoff_quantity_policy: {
        version: 2,
        job_id: a,
        item_ids: [x],
        contributions: [{ job_id: a, item_ids: [x], quantity: 12 }],
      },
    },
  };
  expect(activeTraceContribution(line, x, a)?.gross).toBe(12);
  expect(activeTraceContribution(line, y, b, { id: "part", quantity: 7, takeoff_item_ids: [y] })?.gross).toBe(
    7,
  );
  expect(activeTraceContribution(line, x, a, null)).toBeNull();
  expect(activeTraceContribution(line, y, b)).toBeNull();
});

it("caps each DPGF contribution, including a historical block, independently of the DPGF reference", () => {
  const [a, b, x, y] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const policy = {
    version: 2,
    job_id: b,
    item_ids: [x, y],
    reference_quantity: 45,
    contributions: [
      { job_id: a, item_ids: [x], quantity: 12.4 },
      { job_id: b, item_ids: [y], quantity: 10.2 },
    ],
  };
  const line = {
    source_job_id: b,
    quantity: 45,
    source_metadata: { takeoff_quantity_policy: policy },
  };
  expect(activeTraceContribution(line, x, a)?.gross).toBe(12.4);
  expect(activeTraceContribution(line, y, b)?.gross).toBe(10.2);
  expect(
    activeTraceContribution(
      {
        ...line,
        source_metadata: {
          takeoff_length_rounding: { job_id: b, item_ids: [x, y] },
        },
      },
      x,
      b,
    ),
  ).toBeNull();
});
