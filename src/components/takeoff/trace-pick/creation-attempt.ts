/** A creation sent whose poste may exist (`written`): sent again under the same intention, on the same analysis. */
export type CreationAttempt = { intent: string; written: "unanswered" | "accepted" | null; jobId: string | null };

/** A creation not sent yet: a new intention, nothing written. */
export const freshAttempt = (): CreationAttempt => ({ intent: crypto.randomUUID(), written: null, jobId: null });
