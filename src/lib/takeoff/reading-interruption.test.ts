import { expect, it } from "vitest";
import { readingIssue, retainedReading } from "./reading-interruption";
import { recoveryLabel, type ReadingRecovery } from "./reading-recovery";

it.each([
  ["TAKEOFF_FILE_TYPE_INVALID", "document"], ["TAKEOFF_PDF_CORRUPTED", "document"],
  ["TAKEOFF_PDF_NOT_INTERPRETABLE", "document"], ["TAKEOFF_FILE_TOO_LARGE", "document"],
  ["AI_SAFETY", "document"], ["FORBIDDEN", "access"], ["TAKEOFF_JOB_NOT_RETRIABLE", "changed"],
  ["TAKEOFF_PREPARATION_SOURCE_CHANGED", "changed"], ["TAKEOFF_REQUEST_BUDGET_EXHAUSTED", "budget"],
  ["TAKEOFF_LEVEL_C_BUDGET_EXCEEDED", "budget"], ["TAKEOFF_WORKER_HOST_SILENT", "host"],
  ["TAKEOFF_WORKER_NOT_STARTED", "host"], ["TAKEOFF_WORKER_QUEUE_EXPIRED", "host"],
  ["TAKEOFF_WORKER_OUTCOME_UNKNOWN", "uncertain"], ["TAKEOFF_USAGE_UNRECORDED", "uncertain"],
  ["AI_RATE_LIMIT", "wait"], ["AI_TIMEOUT", "retry"], ["INTERNAL_ERROR", "retry"], [null, "retry"],
])("oriente la reprise pour %s sans exposer de message fournisseur", (code, issue) => {
  expect(readingIssue(code, false)).toBe(issue);
  expect(readingIssue("TAKEOFF_LEVEL_C_INVALID_SCHEMA", true)).toBe("control");
});

it.each<[ReadingRecovery["mode"], number, number, string, string]>([
  ["automatic", 1, 2, "Mesure conservée", "Reprendre le contrôle"],
  ["automatic", 2, 6, "1 partie conservée", "Reprendre la mesure · partie 2 sur 3"],
  ["automatic", 3, 6, "Mesure conservée · partie 2 sur 3", "Reprendre le contrôle · partie 2 sur 3"],
  ["automatic", 6, 6, "Lectures terminées", "Reprendre la consolidation"],
  ["direct", 2, 4, "2 parties conservées", "Reprendre la mesure · partie 3 sur 4"],
  ["direct", 2, 2, "Lectures terminées", "Reprendre la consolidation"],
  ["list", 1, 2, "1 partie conservée", "Reprendre la mesure · partie 2 sur 2"],
  ["list", 2, 2, "Postes relevés", "Reprendre après la lecture des postes"],
])("explique ce qui reste après %s %i/%i", (mode, calls, total, title, action) => {
  const saved = { mode, calls, total, jobId: "job" };
  expect(retainedReading(saved).title).toBe(title);
  expect(recoveryLabel(saved)).toBe(action);
  if (calls < total - 1) expect(retainedReading(saved).next).not.toContain("sans refaire la mesure");
});
