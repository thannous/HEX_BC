import { z } from "zod";
import { asRecord } from "@/lib/value-guards";
import { TakeoffError, TakeoffErrorCode } from "./errors";
import { promptLine } from "./prompt-text";
import type { TakeoffExchange } from "./types";
import { INCOMPLETE_CONTROL } from "./visible-status";
import type { OutlineObservation } from "./estimate-outline";

const paths = /^p([1-9]\d{0,5})(?:_i([1-9]\d{0,6}))?((?:\.(?:measure|unit|quantity|evidence|issues|kind|marks|tag|dn|\d{1,6}))*)$/u;
const reasons = {
  missing: "Ouvrage absent du contrôle", duplicate: "Ouvrage contrôlé deux fois",
  page: "Page de contrôle incorrecte", missingPage: "Page absente du contrôle", repeatPage: "Page contrôlée deux fois",
  unknown: "Ouvrage inconnu", pair: "Quantité et unité à fournir ensemble",
  quantity: "Quantité absente ou invalide", unit: "Unité absente ou invalide",
  evidence: "Justification absente ou invalide", measure: "Mesure incomplète",
  unexpected: "Champ inattendu", invalid: "Réponse de contrôle illisible", refused: "Contrôle refusé par l’IA",
  entry: "Donnée de contrôle invalide",
};
type Reason = keyof typeof reasons;

/** Match the exact observation emitted by outlineChunk, never a similar title on another page or plan. */
export function interruptedControl(job: string, rows: OutlineObservation[], value: unknown) {
  const issue = asRecord(Array.isArray(value) ? value[0] : null);
  if (!issue || !Object.values(reasons).includes(String(issue.reason))) return {};
  const page = typeof issue.page === "number" && Number.isSafeInteger(issue.page) && issue.page > 0 ? issue.page : undefined;
  const work = typeof issue.designation === "string" ? promptLine(issue.designation, 120) : undefined;
  const { part, id } = issue;
  const measured = page && work && typeof part === "number" && typeof id === "number"
    ? rows.find(row => row.id === [job, part - 1, id - 1].join(":") && row.stage === "first" &&
      row.page === page && promptLine(row.label, 120) === work) : undefined;
  return { page, work, reason: String(issue.reason),
    ...(measured && typeof measured.quantity === "number" && Number.isFinite(measured.quantity) && measured.unit &&
      { measurement: { quantity: measured.quantity, unit: measured.unit } }) };
}
type Problem = { page?: number; id?: number; field?: string; reason: Reason; code?: string };

// Provider errors can contain arbitrary input. Only schema-owned paths and error codes are allowed.
export function controlIssues(error: z.ZodError | SyntaxError, refused = false): Problem[] {
  if (refused || !(error instanceof z.ZodError)) return [{ reason: refused ? "refused" : "invalid" }] satisfies Problem[];
  return error.issues.slice(0, 12).map<Problem>(issue => {
    const field = issue.path.join(".");
    const match = paths.exec(field);
    const reason = issue.code === "unrecognized_keys" ? "unexpected" : "entry";
    if (!match) return { reason, code: issue.code };
    const reported = fromPath(match, issue.code);
    return issue.code === "unrecognized_keys" ? { ...reported, reason } : reported;
  });
}

function fromPath(match: RegExpExecArray, code: string): Problem {
  const part = match[3].split(".").at(-1);
  const reason = !part ? (match[2] ? "missing" : "missingPage")
    : part === "quantity" || part === "unit" || part === "measure" || part === "evidence" ? part : "entry";
  return { page: Number(match[1]), ...(match[2] && { id: Number(match[2]) }), field: match[0], reason, code };
}

export function incomplete(...problems: Problem[]) {
  return new TakeoffError({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA, status: 422, retryable: false,
    message: INCOMPLETE_CONTROL, details: { controlIssues: problems.slice(0, 12) } });
}

export function rejectedControl(error: TakeoffError, original: unknown, exchange: TakeoffExchange | undefined,
  part: number, start: number, sourcePages?: readonly number[]) {
  const details = asRecord(error.details);
  const diagnosis = asRecord(details?.diagnosis);
  let issues: Problem[] = [];
  if (original instanceof z.ZodError) issues = controlIssues(original);
  else if (Array.isArray(details?.controlIssues)) issues = details.controlIssues;
  else if (Array.isArray(diagnosis?.issues)) for (const issue of diagnosis.issues) {
    const path = String(issue.path).replace(/^\$\./u, "").replace(/\[(\d+)\]/gu, ".$1");
    const match = paths.exec(path);
    if (match) issues.push(fromPath(match, issue.code));
  }
  if (!issues.length) issues.push({ reason: "invalid" });
  const control = issues.slice(0, 12).map(({ id, page, reason, field, code }) => {
    const item = id ? exchange?.items[id - 1] : undefined;
    const expected = item?.source_page ?? page;
    const index = expected && start + expected - 2;
    return { part, id, field, code, reason: reasons[reason], ...(item && { designation: promptLine(item.designation, 120) }),
      ...(index !== undefined && { page: sourcePages?.[index] ?? index + 1 }),
      ...(page && expected !== page && { receivedLocalPage: page }) };
  });
  const result = new TakeoffError({ code: error.code, status: 422, retryable: false, level: "C", jobId: error.jobId,
    message: INCOMPLETE_CONTROL, details: { ...details, issues: undefined, controlIssues: undefined, control } });
  // The job-scoped diagnostic keeps the label. General process logs identify the work by its local id only.
  console.error("takeoff.control.rejected", { jobId: error.jobId, control: control.map(({ id, field, page, reason, code }) =>
    ({ part, id, field, page, reason, code })) });
  return result;
}
