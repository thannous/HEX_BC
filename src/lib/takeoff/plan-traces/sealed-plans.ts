import { z } from "zod";

/** Two sizes of one page, to a thousandth (the counted marks' rule, count-marks-view.ts sameCountPage). */
export const closeSize = (a: number, b: number) => Math.abs(a - b) <= 0.001 * Math.max(a, b);

/** A source of a takeoff's confirmed preparation, the fields that tell which bytes it sealed (preparation.ts). */
export const sealedSourceSchema = z.object({ document_id: z.string(), kind: z.string(), active: z.boolean(), confirmed: z.boolean(),
  plan_set_id: z.string().nullable().optional(), content_hash: z.string().nullable().optional() });

/** A takeoff as read for its seal: its plan set and the sources of its confirmed preparation. */
export type SealingJob = { plan_set_id: string | null; sources: unknown };

/** The plans a takeoff sealed, as attested-plan-source.ts's sealedTakeoffPlanSources keeps them: active, confirmed, of its set. */
export function sealedPlans(job: SealingJob) {
  if (!Array.isArray(job.sources) || !job.plan_set_id) return [];
  return job.sources.flatMap((entry) => {
    const source = sealedSourceSchema.safeParse(entry);
    return source.success && source.data.kind === "plan" && source.data.active && source.data.confirmed
      && source.data.plan_set_id === job.plan_set_id ? [source.data] : [];
  });
}

/** Whether the takeoff sealed this copy (its file id in lower case) with these bytes (the digest in lower case). */
export function sealsCopy(job: SealingJob, fileIdLower: string, digest: string) {
  return sealedPlans(job).some((source) => source.document_id.toLowerCase() === fileIdLower
    && source.content_hash?.toLowerCase() === digest);
}
