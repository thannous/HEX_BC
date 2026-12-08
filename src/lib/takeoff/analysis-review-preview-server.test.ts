import { expect, it, vi } from "vitest";

import { readAnalysisPlanReviews } from "./analysis-review-preview-server";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { readAllRows } from "@/lib/supabase/read-all";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/in-chunks", () => ({ selectInChunks: vi.fn() }));
vi.mock("@/lib/supabase/read-all", () => ({ readAllRows: vi.fn() }));

function answer(id: string, jobId: string, plan: string, outcome = "measured") {
  return { id: `answer-${id}`, item_id: id, job_id: jobId, plan_logical_id: plan, plan_file_id: `file-${plan}`, outcome };
}

function current(item: ReturnType<typeof answer>, decision: string, currentJob = item.job_id) {
  return { item_id: item.item_id, decision, readings: [{ plan_logical_id: item.plan_logical_id,
    answer: { answer_id: item.id, job_id: currentJob } }] };
}

it("counts effective decisions only for the current plan in its initial Atelier view and keeps uncertain facts separate", async () => {
  const measured = answer("a", "initial", "p1");
  const uncertain = answer("b", "initial", "p1", "uncertain");
  const absent = answer("c", "initial", "p1", "not_found");
  const historic = answer("d", "historical", "p2");
  const sent = answer("e", "sent", "p3");
  const hidden = answer("f", "hidden", "p4");
  const mixed = [answer("g", "mixed", "p2"), answer("g", "mixed", "p3")];
  const answers = [measured, uncertain, absent, historic, sent, hidden, ...mixed];
  const plans = ["p1", "p2", "p3"].map((id) => ({
    id: `file-${id}`, file_name: `Plan-fictif-${id}.pdf`,
    metadata: id === "p1" ? { original_file_name: "Plan fictif R+1.pdf" } : null,
  }));
  vi.mocked(readAllRows).mockResolvedValue({ data: answers, error: null, count: answers.length });
  vi.mocked(selectInChunks).mockResolvedValue({ data: plans, error: null });
  const rpc = vi.fn((_name: string, { p_plan_logical_id }: { p_plan_logical_id: string }) => ({
    select: async () => ({ error: null, data: p_plan_logical_id === "p1"
      ? [current(measured, "accepted"), current(uncertain, "pending"), current(absent, "pending")]
      : [current(historic, "accepted", "reread")] }),
  }));
  const jobs = ["initial", "historical", "sent", "hidden", "mixed"].map((id) => ({ id, sent: id === "sent" }));

  const result = await readAnalysisPlanReviews({ rpc } as never, { tenantId: "tenant", projectId: "project" }, "list", jobs);

  expect(result).toEqual([
    { jobId: "initial", planKey: "p1", planName: "Plan fictif R+1.pdf", toDecide: 1, total: 2, sent: false },
    { jobId: "historical", planKey: "p2", planName: plans[1].file_name, toDecide: null, total: null, sent: false },
    { jobId: "sent", planKey: "p3", planName: plans[2].file_name, toDecide: 0, total: null, sent: true },
  ]);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledWith("read_takeoff_item_table", {
    p_tenant_id: "tenant", p_project_id: "project", p_plan_logical_id: "p1",
    p_item_ids: ["a", "b", "c"], p_offset: 0, p_limit: 3,
  });
});
