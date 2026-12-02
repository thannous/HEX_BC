import { describe, expect, it, vi } from "vitest";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";

import { runTakeoffWorkflow } from "./takeoff-review-state";

// TI-745, review: an answer of another affaire, arrived after the member changed page, acts on nothing.
const PROJECT = "7c1e0000-0000-4000-8000-000000000001";
const OTHER = "7c1e0000-0000-4000-8000-000000000002";
const next = { type: "next" } as const;

describe("a takeoff request of the assistant", () => {
  it("is run by the review of its own affaire only", () => {
    const run = vi.fn(async () => null);
    const review = { projectId: PROJECT, run } as unknown as TakeoffReviewController;
    expect(runTakeoffWorkflow(review, { kind: "takeoff", projectId: OTHER, action: next })).toBe(false);
    expect(runTakeoffWorkflow(null, { kind: "takeoff", projectId: PROJECT, action: next })).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(runTakeoffWorkflow(review, { kind: "takeoff", projectId: PROJECT, action: next })).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith(next);
  });
});
