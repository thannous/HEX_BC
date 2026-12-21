import { expect, it } from "vitest";
import { readingLine } from "./reading-progress";
import { readingSteps } from "./reading-steps";
import { INCOMPLETE_CONTROL } from "./visible-status";

const start = "2026-01-30T09:00:00Z";
const request = { created_at: start, admitted_at: start };
const base = { started_at: start, status: "processing", method: "automatic", error_code: null,
  reading_progress: null, completed_at: null, analysis_finished_at: null };
const steps = (job: Parameters<typeof readingSteps>[0]) => readingSteps(job, readingLine(job, "Plan", null), request);

it("ne simule pas les étapes et distingue une lecture directe du contrôle automatique", () => {
  expect(steps(base).find(step => step.state === "current")?.title).toMatch(/non transmise/);
  const reading = { ...base, reading_progress: { stage: "measuring", part: 2, total: 3 } };
  expect(steps(reading).find(step => step.state === "current")?.title).toMatch(/mesure IA · partie 2 sur 3/);
  expect(steps({ ...reading, method: "list" }).some(step => step.title.includes("indépendant"))).toBe(false);
  expect(steps({ ...base, reading_progress: { stage: "checking" } }).find(step => step.state === "current")?.title)
    .toBe("Contrôle indépendant");
  expect(steps({ ...base, status: "completed" }).at(-1)).toMatchObject({ title: "Revue des quantités", state: "current" });
});

it("rattache l’échec à la bonne lecture et garde uniquement les durées de cette tentative", () => {
  const failed = { ...base, status: "failed", error_code: "TAKEOFF_LEVEL_C_INVALID_SCHEMA" };
  const measure = { chunk_index: 0, status: "success", duration_ms: 75000, created_at: start };
  const check = { chunk_index: 1, status: "failed", duration_ms: 35000, created_at: start };
  const values = steps({ ...failed, error_message: INCOMPLETE_CONTROL,
    metrics: [measure, check, { ...measure, created_at: "2026-01-29T09:00:00Z" }] });
  expect(values.slice(-2)).toEqual([
    { title: "Identification et mesure IA", state: "done", time: "1 min 15 s" },
    { title: "Contrôle indépendant", state: "stopped", time: "35 s" },
  ]);
  expect(steps({ ...failed, metrics: [{ ...measure, status: "failed" }] })).toContainEqual(
    { title: "Identification et mesure IA", state: "stopped", time: "1 min 15 s" });
});

it("conserve le dernier signal du poste après la libération du bail, même si les durées manquent", () => {
  const failed = { ...base, status: "failed", error_code: "AI_TIMEOUT", analysis_outcome: "failure" };
  const line = readingLine(failed, "Feuille A", "Délai dépassé.");
  expect(readingSteps(failed, line, request, undefined, { stage: "checking", part: 2, total: 3 }).at(-1))
    .toMatchObject({ title: "Contrôle indépendant · partie 2 sur 3", state: "stopped" });
  expect(readingSteps(failed, line, request, undefined, { stage: "preparing" }).slice(2))
    .toMatchObject([{ title: "Préparation du plan", state: "stopped" }]);
});
