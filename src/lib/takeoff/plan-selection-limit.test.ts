import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { localTakeoffAdmissionSql } from "@/test/local-dev-takeoff";

const url = "http://127.0.0.1:54321";
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
describe("plan selection for a preparation", () => {
  it.each([
    ["production", url, "50", 20],
    ["development", "https://example.org", "50", 20],
    ["development", url, "", 20],
    ["development", url, "50", 50],
  ] as const)("checks the launch and the brief for %s / %s / %s", async (mode, backend, marker, limit) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", backend);
    vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT", marker);
    const { briefPlanSelectionSchema } = await import("./brief-plan-choice");
    const { TAKEOFF_LAUNCH_MAX_UNITS } = await import("./launch-request");
    const { inspectPlanSetResourceBudget } = await import("./plans");
    expect(TAKEOFF_LAUNCH_MAX_UNITS).toBe(limit);
    const files = Array.from({ length: 51 }, () => ({
      id: randomUUID(), version: "a".repeat(64), file_size_bytes: 4096, page_count: 1,
    }));
    const selected = files.map(({ id, version }) => ({ id, version }));
    expect(briefPlanSelectionSchema.safeParse(selected.slice(0, limit)).success).toBe(true);
    expect(briefPlanSelectionSchema.safeParse(selected.slice(0, limit + 1)).success).toBe(false);
    expect(inspectPlanSetResourceBudget(files.slice(0, limit), { selection: true }).violation).toBeNull();
    expect(inspectPlanSetResourceBudget(files.slice(0, limit + 1), { selection: true }).violation).toBe("file_count");
    expect(inspectPlanSetResourceBudget(files.slice(0, 21)).violation).toBe("file_count");
  });

  it("admits a selected set of 50 small PDFs during job creation only on configured development stacks", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT", "50");
    const { resolvePlanSetSourceFile } = await import("./job-creation-repository");
    const files = Array.from({ length: 50 }, (_, i) => ({ id: randomUUID(), file_size_bytes: 4096,
      page_count: 1, file_path: `plans/${i}.pdf`, file_name: `Plan ${i}.pdf`, file_type: "application/pdf" }));
    const query = { from: () => query, select: () => query, eq: () => query, order: () => query,
      in: () => query, range: async () => ({ data: files, error: null, count: files.length }) };
    const params = { supabase: query as never, tenantId: randomUUID(), jobId: randomUUID(), planSetId: randomUUID(), maxPages: 80 };
    await expect(resolvePlanSetSourceFile({ ...params, selectedFileIds: files.map(f => f.id) }))
      .resolves.toMatchObject({ sourceFileSizeBytes: 50 * 4096 });
    await expect(resolvePlanSetSourceFile(params)).rejects.toMatchObject({ status: 413 });
  });

  it("ties the local switch to the exact migrated and configured launch guards", () => {
    const sql = localTakeoffAdmissionSql("a".repeat(64));
    for (const [file, name] of [
      ["20261123061045_takeoff_count_mark_reading.sql", "assert_takeoff_launch_seal"],
      ["20261124211251_takeoff_brief_plan_choice.sql", "confirm_affaire_brief_with_choice"],
    ]) {
      const body = readFileSync("supabase/migrations/" + file, "utf8").split("function private." + name + "(")[1].split("$$")[1];
      const local = body.replace("units not between 1 and 20", "units not between 1 and 50")
        .replace("jsonb_object_keys(remaining)) > 20", "jsonb_object_keys(remaining)) > 50")
        .replace("Choisissez au maximum 20 plans", "Choisissez au maximum 50 plans");
      expect(local).not.toBe(body);
      for (const text of [body, local]) expect(sql).toContain(createHash("md5").update(text).digest("hex"));
    }
  });
});
