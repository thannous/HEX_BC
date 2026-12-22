import { z } from "zod";

export const recoverySchema = z.strictObject({
  mode: z.enum(["automatic", "direct", "list"]),
  jobId: z.uuid(), calls: z.int().positive().max(4000), total: z.int().positive().max(4000),
}).refine(value => value.calls <= value.total && (value.mode !== "automatic" || value.total % 2 === 0));
export type ReadingRecovery = z.infer<typeof recoverySchema>;

/** What the browser may know of a saved reading, without the rest of its row. */
export function recoveryOf({ jobId, mode, calls, total }: ReadingRecovery): ReadingRecovery {
  return { jobId, mode, calls, total };
}

export function recoveryLabel({ calls, total, mode }: ReadingRecovery) {
  if (calls === total) return mode === "list" ? "Reprendre après la lecture des postes" : "Reprendre la consolidation";
  if (mode !== "automatic") return `Reprendre la mesure · partie ${calls + 1} sur ${total}`;
  const part = total > 2 ? " · partie " + (Math.floor(calls / 2) + 1) + " sur " + total / 2 : "";
  return (calls % 2 ? "Reprendre le contrôle" : "Reprendre la mesure") + part;
}
