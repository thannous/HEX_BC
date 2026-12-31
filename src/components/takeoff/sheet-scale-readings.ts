import { z } from "zod";

import { browserStorage } from "@/lib/takeoff/browser-preference-store";
import type { TakeoffPreparationSource as Source } from "@/lib/takeoff/preparation";
import { SHEET_SCALE_DENOMINATOR_MAX } from "@/lib/takeoff/sheet-scale-input";
import { scaleBook } from "@/lib/takeoff/sheet-zones";
import { SCALE_RULE_VERSION } from "@/lib/takeoff/vectors/scale";
import type { ScaleReading } from "./TakeoffCalibrationReferencePicker";

type Proposal = ScaleReading & { cached?: boolean };
export type Inspection = { hash: string; count: number; pages: Map<number, Proposal> };

const ratio = z.number().positive().max(SHEET_SCALE_DENOMINATOR_MAX);
const record = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  count: z.number().int().positive(),
  pages: z.array(z.object({
    page: z.number().int().positive(), candidates: z.array(ratio).max(128),
    denominator: ratio.nullable(), multiple: z.boolean(), denied: z.boolean().optional(),
  })).max(2000),
});

// Only observations, never the PDF, its name, the user's choices or the preview URL.
function cacheKey(owner: string, source: Source) {
  return "mergeone:scale-readings:2:" + JSON.stringify([owner, source.document_id, source.source_version, SCALE_RULE_VERSION]);
}

function consistent(source: Source, hash: string, count: number) {
  return [source.content_hash, source.sheet_scales?.sha256, scaleBook(source)?.sha256].every(value => !value || value === hash)
    && [source.sealed_page_count, source.page_count].every(value => !value || value === count);
}

export function restoreReadings(owner: string | null, sources: readonly Source[]) {
  const readings = new Map<string, Inspection>();
  const storage = browserStorage();
  if (!storage || !owner) return readings;
  for (const source of sources) {
    if (!source.source_version || !source.active || source.kind !== "plan" || source.plan_scope === "reference") continue;
    try {
      const raw = storage.getItem(cacheKey(owner, source));
      if (!raw) continue;
      const { hash, count, pages } = record.parse(JSON.parse(raw));
      if (!consistent(source, hash, count) || pages.some(p => p.page > count)) continue;
      readings.set(source.document_id, { hash, count, pages: new Map(pages.map(({ page, ...values }) =>
        [page, { ...values, hash, pageCount: count, cached: true }])) });
    } catch { /* An unavailable or invalid entry is equivalent to a first visit. */ }
  }
  return readings;
}

export function mergeReadings(previous: Inspection | undefined, next: Inspection): Inspection {
  const same = previous?.hash === next.hash && previous.count === next.count;
  const pages = new Map(same ? previous.pages : undefined);
  for (const [page, value] of next.pages) {
    if (!value.unreadable) pages.set(page, value);
  }
  return { ...next, pages };
}

export function persistReadings(owner: string | null, source: Source, reading: Inspection) {
  if (!owner || !source.source_version) return true;
  const { hash, count, pages } = reading;
  try {
    const storage = browserStorage();
    if (!storage) return false;
    const key = cacheKey(owner, source);
    if (!consistent(source, hash, count) || !pages.size) {
      storage.removeItem(key);
      return true;
    }
    const data = record.parse({ hash, count, pages: Array.from(pages,
      ([page, { denominator, multiple, candidates, denied }]) => ({ page, denominator, multiple, candidates, denied })) });
    storage.setItem(key, JSON.stringify(data));
    return true;
  } catch { return false; }
}
