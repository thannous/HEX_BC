import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { withLabelMarks, type CountMarkGenerationPayload } from "./count-mark-labels-server";
import type { LabelMark } from "./count-mark-labels";

// A paid generation (the opted-in readers' marks) and the free labels of the same job, on a fictional 700 × 500 page.
const geometry = { version: 1 as const, view_box: [0, 0, 700, 500] as [number, number, number, number], rotation: 0 as const,
  user_unit: 1, width: 700, height: 500 };
const paid: CountMarkGenerationPayload = { pages: [{ page: 2, geometry }],
  marks: [{ page: 2, x: 0.5, y: 0.5, proposals: [{ item_id: "poste-wc", state: "proposed", method: "vector", source_key: "pin:vector:2:0:0" }] }] };
const label = (x: number, page = 2, item = "poste-wc"): LabelMark => ({ page, x, y: 0.5, proposals: [{ item_id: item, state: "proposed",
  method: "label_text", method_version: "1", source_key: `label:${page}:o1:${x}`, observation_ordinal: 1, raw_frame: "visible_page_points",
  raw_centre: [x * 700, 250], raw_box: [x * 700 - 5, 245, x * 700 + 5, 255], source_ref: "texte:WC" }] });

describe("label marks beside a paid generation", () => {
  it("joins a label on the same object as a paid mark of its item, keeps others apart, and leaves unframed pages out", () => {
    const merged = withLabelMarks(paid, [label(0.502), label(0.2), label(0.5, 7), label(0.501, 2, "poste-lavabo")]);
    expect(merged.pages).toEqual(paid.pages);
    const marks = merged.marks as Array<{ x: number; proposals: Array<{ method: string; item_id: string }> }>;
    expect(marks).toHaveLength(3);
    expect(marks[0].proposals.map((proposal) => proposal.method)).toEqual(["vector", "label_text"]);
    expect(marks.slice(1).map((mark) => [mark.x, mark.proposals[0].item_id])).toEqual([[0.2, "poste-wc"], [0.501, "poste-lavabo"]]);
    // The paid generation given is untouched.
    expect((paid.marks[0] as { proposals: unknown[] }).proposals).toHaveLength(1);
  });
});
