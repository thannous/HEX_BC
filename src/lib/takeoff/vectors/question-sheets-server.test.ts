import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createSupabaseFake, filterValue, type FakeQuery } from "@/lib/takeoff/metre-m3.test-utils";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";
import type { QuestionSheet } from "@/lib/takeoff/vectors/question-sheet";

import { saveQuestionSheets } from "./question-sheets-server";

// What a reading asks, written after its publication. Ways it could be wrong, written with it:
// - a sheet's questions land on another reading, another file or another page;
// - a write that touched no row passes for a success, so that a sheet asks nothing and nobody knows;
// - a failure here loses the paid reading it follows.

const id = (n: number) => `c2000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [TENANT, JOB, RESULT, PLAN] = [1, 2, 3, 4].map(id);
const questions = (left_out: number): QuestionSheet => ({ version: 1, list: { pens: [], questions: [], aside: [], counted: {}, read: {}, left_out }, strokes: {} });
const outcome = (page: number, over: Partial<VectorPageOutcome> = {}): VectorPageOutcome => ({
  document: { kind: "plan_file", plan_file_id: PLAN }, fileName: "Plan RDC.pdf", page, record: {} as never, items: [], error: null, questions: questions(page), ...over });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => { logged = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { logged.mockRestore(); });

async function save(outcomes: VectorPageOutcome[], answer: (query: FakeQuery, call: number) => { data: unknown; error: unknown }) {
  let call = 0;
  const fake = createSupabaseFake({ tables: { takeoff_vector_pages: (query) => answer(query, call++) } });
  await saveQuestionSheets({ supabase: fake.client as never, job: { id: JOB, tenant_id: TENANT }, resultId: RESULT, outcomes });
  return fake.queries;
}
const written = () => ({ data: [{ id: id(9) }], error: null });

describe("saveQuestionSheets", () => {
  it("writes each sheet's questions on its own page of this result", async () => {
    const queries = await save([outcome(1), outcome(2)], written);
    expect(queries.map(({ operation, payload, filters }) => [operation, payload, Object.fromEntries(filters.map(({ column, value }) => [column, value]))])).toEqual([1, 2].map((page) =>
      ["update", { questions: questions(page) }, { tenant_id: TENANT, result_id: RESULT, plan_file_id: PLAN, source_page: page }]));
    expect(logged).not.toHaveBeenCalled();
  });

  it("writes nothing for a page not kept, an upload, or a page without questions", async () => {
    expect(await save([outcome(1, { record: null }), outcome(2, { questions: undefined }),
      outcome(3, { document: { kind: "job_upload" } as never })], written)).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  it("tries a failed write again, once", async () => {
    const queries = await save([outcome(1)], (_, call) => (call === 0 ? { data: null, error: { code: "57014", message: "canceling statement" } } : written()));
    expect(queries).toHaveLength(2);
    expect(logged).not.toHaveBeenCalled();
  });

  it("says which pages could not be written, a page not found included, and never throws", async () => {
    await save([outcome(1), outcome(2), outcome(3)], (query) => {
      if (filterValue(query, "source_page") === 1) return { data: [], error: null };
      if (filterValue(query, "source_page") === 2) throw new Error("fetch failed");
      return written();
    });
    expect(logged).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith("takeoff.vector.questions_unsaved", expect.objectContaining({ job_id: JOB, tenant_id: TENANT, result_id: RESULT, pages: expect.arrayContaining([1, 2].map((page) => ({ plan_file_id: PLAN, page }))) }));
  });

  it("does not insist with a database that has no such column yet", async () => {
    const queries = await save(Array.from({ length: 30 }, (_, page) => outcome(page + 1)), () => ({ data: null, error: { code: "PGRST204", message: "Could not find the 'questions' column" } }));
    expect(queries.length).toBeLessThanOrEqual(4);
    expect(logged).toHaveBeenCalledOnce();
    expect(logged.mock.calls[0][1]).toMatchObject({ pages: expect.objectContaining({ length: 30 }) });
  });
});
