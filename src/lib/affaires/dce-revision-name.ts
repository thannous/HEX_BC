import { readIndexedPlanFilename } from "@/lib/takeoff/plan-revision-identity";
import { intakeDrawingNumber } from "./intake-plan-revisions";

// Explicit labels are useful in any format. An unlabelled code at the start
// of a name (P01, P02...) identifies a document, not a series of revisions.
const label = /(?:^|[-_ .])(?:IND(?:ICE)?|R[EÉ]V(?:ISION)?|VERSION)[-_ .]*([A-Z]\d{0,3}|\d{1,3}|[A-Z]{2,3}$)(?=[-_ .]|$)/;
const version = /[-_ .](V\d{1,3})$/;
const drawingIndex = /[-_ .]([PCR]\d{1,3})(?=[-_ .]|$)/;
const date = /[-_ .](?:\d{4}[-.]\d\d[-.]\d\d|\d\d[-.]\d\d[-.]\d{4}|20\d{6})$/;

export function revisionName(name: string, reference?: string) {
  const filename = name.normalize("NFC").trim().toUpperCase();
  const dot = filename.lastIndexOf(".");
  const format = filename.slice(dot + 1);
  const drawing = format === "PDF" || format === "DWG" || format === "DXF";
  const stem = filename.slice(0, dot).replace(date, "");
  const ref = reference?.toUpperCase();
  const prefix = ref && stem.startsWith(ref) ? ref : "";
  const rest = stem.slice(prefix.length);
  const token = label.exec(rest) ?? version.exec(rest) ?? (drawing ? drawingIndex.exec(rest) : null);
  const base = token ? prefix + rest.replace(token[0], " ") : stem;

  // Share the intake convention for compact plan numbers (VP-125_A, VP125 B).
  // Only a drawing number can qualify a lone letter. "Zone A" stays intact.
  const compact = drawing && /^[A-Z]{1,14}[-_ .]?\d{2,}(?:[-_ ][A-Z])?$/.test(base.trim())
    ? readIndexedPlanFilename(base.trim() + ".pdf") : null;
  const number = compact?.number ? intakeDrawingNumber(compact.number) : undefined;
  const index = token?.[1] ?? compact?.revision ?? undefined;
  const bare = number ?? base.replace(/[-_ .]+/g, " ").trim();
  const conflict = !!(compact?.revision && compact.revision !== index)
    || !!(token && label.test(base) && label.exec(base)?.[1] !== index);
  return { format, index, bare, number, conflict };
}
